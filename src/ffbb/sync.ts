// Synchronisation des équipes, matchs, scores et classements FFBB.
// Source : l'API ffbb-api.desimone.fr (voir api.ts), le site competitions.ffbb.com bloquant les robots.
//
// Règles de fusion :
// - les matchs "source: ffbb" sont entièrement gérés ici (recréés à chaque synchro) ;
//   les autres matchs (amicaux, saisis à la main) ne sont jamais touchés ;
// - pour les équipes, seuls les champs FFBB sont mis à jour (championnat, lien, classement) ;
//   nom, coach, entraînements, effectif restent ceux saisis dans data/teams.json ;
// - une équipe nouvellement engagée à la FFBB est ajoutée automatiquement ;
// - en cas d'erreur, rien n'est écrit : le site garde les données précédentes.

import { open, rm, stat } from "node:fs/promises";
import path from "node:path";
import { club } from "../config.js";
import { readJson, writeJson } from "../data/repository.js";
import type { Match, Team } from "../data/types.js";
import { localLogo } from "./logos.js";
import { getClubTeams, getMatchSalle, getStandings, getTeamPage } from "./api.js";
import { ffbbUrl, type FfbbClubTeam, type FfbbEngagementRef, type FfbbRencontre } from "./client.js";

export interface SyncStatus {
  lastAttempt: string;
  lastSuccess?: string;
  error?: string;
  teams?: number;
  matches?: number;
}

export const STATUS_FILE = "ffbb-sync.json";
const VENUE_REFRESH_DAYS = 14; // la salle des matchs proches est revérifiée (changement de dernière minute)

// ---------- Mise en forme des noms (la FFBB écrit tout en majuscules) ----------

// Mots laissés en minuscules hors début de nom ("Salle des sports", "Gymnase municipal")
const SMALL_WORDS = new Set([
  "de", "du", "des", "la", "le", "les", "et", "en", "sur", "aux", "au",
  "sports", "municipal", "municipale", "intercommunal", "intercommunale", "omnisports", "polyvalente", "polyvalent",
]);

function titleCaseWord(word: string, first: boolean): string {
  if (!/[A-Za-zÀ-ÿ]/.test(word)) return word; // "17", "-", "&"
  if (word === "ST") return "Saint";
  if (word === "STE") return "Sainte";
  if (word.includes("'")) {
    const [a, b] = word.split("'", 2);
    return `${a.toLowerCase()}'${titleCaseWord(b, true)}`;
  }
  const lower = word.toLowerCase();
  if (!first && SMALL_WORDS.has(lower)) return lower;
  if (!/[AEIOUYÀ-Ý]/i.test(word) && word.length <= 5) return word.toUpperCase(); // sigles : BBMB, CTC
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function prettify(raw: string, names: Record<string, string>): string {
  const clean = raw.trim().replace(/\s+/g, " ");
  if (names[clean]) return names[clean];
  return clean.split(" ").map((w, i) => titleCaseWord(w, i === 0)).join(" ");
}

function teamName(ref: FfbbEngagementRef, names: Record<string, string>): string {
  const n = prettify(ref.nom, names);
  return ref.numeroEquipe && ref.numeroEquipe !== "1" ? `${n} ${ref.numeroEquipe}` : n;
}

/** "SAINT-JEAN-D'ANGELY" → "Saint-Jean-d'Angely" (accents : data/ffbb-noms.json) */
function cityName(raw: string, names: Record<string, string>): string {
  const clean = raw.trim().replace(/\s+/g, " ");
  if (names[clean] ?? names[clean.toUpperCase()]) return names[clean] ?? names[clean.toUpperCase()];
  if (clean !== clean.toUpperCase()) return clean; // déjà en minuscules
  return clean
    .split(" ")
    .map((w, i) => w.split("-").map((part, j) => titleCaseWord(part, i === 0 && j === 0)).join("-"))
    .join(" ");
}

/** "CIRE SPORTS - 2" (libellé du classement) → "Ciré Sports 2" */
function labelName(label: string, names: Record<string, string>): string {
  const m = label.match(/^(.*) - (\d+)$/);
  return m ? `${prettify(m[1], names)} ${m[2]}` : prettify(label, names);
}

// ---------- Équipes du club ----------

const slugify = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function defaultTeamName(t: FfbbClubTeam): string {
  const cat = t.categorie === "SE" ? "Seniors" : t.categorie;
  // Équipes mixtes (mini-basket) : catégorie seule, numérotée à partir de la 2e ("U11", "U11-2")
  if (t.sexe === "X") return t.numeroEquipe && t.numeroEquipe !== "1" ? `${cat}-${t.numeroEquipe}` : cat;
  const gender = t.sexe === "M" ? "Masculins" : t.sexe === "F" ? "Féminines" : "Mixte";
  const num = t.numeroEquipe && t.numeroEquipe !== "1" ? ` ${t.numeroEquipe}` : "";
  return `${cat} ${gender}${num}`;
}

/** Identité stable d'une équipe d'une saison à l'autre : catégorie, sexe et numéro ("SE-M-1") */
const ffbbKey = (t: FfbbClubTeam) => `${t.categorie}-${t.sexe}-${t.numeroEquipe || "1"}`;

/** Évite deux équipes avec la même adresse de page */
function uniqueSlug(base: string, teams: Team[]): string {
  let slug = base;
  for (let i = 2; teams.some((t) => t.slug === slug); i++) slug = `${base}-${i}`;
  return slug;
}

/** Nom court de la compétition pour regrouper les matchs d'une équipe : "Phase 2", "Coupe 17 Michel Château, 1/16ème de finale" */
function competitionLabel(t: FfbbClubTeam, phase = 1): string {
  if (t.type === "DIV" && phase > 1) return `Phase ${phase}`;
  if (t.type === "DIV") return "Championnat";
  // "Coupe 17 Michel Château - Seniors Masculins - 1/16ème de Finale" : sans la catégorie
  return t.label
    .split(" - ")
    .filter((part) => !/\b(seniors?|U\d+|masculin|f[ée]minin|mixte)/i.test(part))
    .join(", ")
    .replace(/Finale\b/, "finale");
}

function championship(t: FfbbClubTeam): string {
  // Code de compétition inconnu (compétition absente du moteur de recherche) : pas de parenthèses vides
  return [t.competition ? `${t.label} (${t.competition})` : t.label, t.phase, t.poule?.replace(/^Poule/, "poule")].filter(Boolean).join(", ");
}

// ---------- Synchronisation ----------

// Verrou partagé entre processus (serveur + commande manuelle) : une seule synchro à la fois
const LOCK_FILE = path.resolve("data", ".ffbb-sync.lock");
const LOCK_STALE_MS = 10 * 60 * 1000;

async function acquireLock(): Promise<boolean> {
  try {
    await (await open(LOCK_FILE, "wx")).close();
    return true;
  } catch {
    const info = await stat(LOCK_FILE).catch(() => undefined);
    if (info && Date.now() - info.mtimeMs > LOCK_STALE_MS) {
      await rm(LOCK_FILE, { force: true }); // verrou abandonné (processus interrompu)
      return acquireLock();
    }
    return false;
  }
}

export async function syncFromFfbb(log: (msg: string) => void = console.log): Promise<SyncStatus> {
  if (!(await acquireLock())) {
    log("FFBB : une synchronisation est déjà en cours, abandon");
    return { lastAttempt: new Date().toISOString(), error: "synchronisation déjà en cours" };
  }
  try {
    return await runSync(log);
  } finally {
    await rm(LOCK_FILE, { force: true });
  }
}

async function runSync(log: (msg: string) => void): Promise<SyncStatus> {
  const status: SyncStatus = { ...(await readJson<SyncStatus | null>(STATUS_FILE, null)), lastAttempt: new Date().toISOString() };

  try {
    const [teams, matches, names] = await Promise.all([
      readJson<Team[]>("teams.json", []),
      readJson<Match[]>("matches.json", []),
      readJson<Record<string, string>>("ffbb-noms.json", {}),
    ]);
    const previous = new Map(matches.filter((m) => m.source === "ffbb").map((m) => [m.id, m]));

    const clubTeams = await getClubTeams(club.ffbbClubPath, club.ffbbOrganismeId);
    if (clubTeams.length === 0) throw new Error("aucune équipe trouvée sur la page du club FFBB");
    log(`FFBB : ${clubTeams.length} équipe(s) engagée(s)`);

    const ffbbMatches: Match[] = [];
    const engaged = new Set<Team>(); // équipes trouvées à la FFBB lors de cette synchro
    const matchCount = new Map<string, number>();
    const clubIds = new Set(clubTeams.map((ct) => ct.id));
    const teamByEngagement = new Map<string, Team>();
    const derbies: [Match, string][] = []; // matchs entre deux équipes du club, adversaire à renommer

    // Championnat d'abord : c'est lui qui donne l'identifiant, le lien et le classement de l'équipe.
    // Les autres engagements de la même équipe (coupe…) ne font qu'ajouter leurs matchs.
    // Phases du championnat dans l'ordre (phase 1, phase 2…), la dernière disponible donnant le classement
    // Le numéro de phase est écrit dans le libellé (« … - Phase 2 »), ou non (U11-2 passée de « Division 3 » en
    // « Division 4 ») : les championnats d'une même équipe sont alors numérotés dans l'ordre de leur engagement
    const phases = new Map<string, number>();
    for (const ct of clubTeams.filter((t) => t.type === "DIV").sort((a, b) => a.id.localeCompare(b.id))) {
      const explicit = Number(ct.label.match(/phase\s*(\d+)/i)?.[1]);
      const before = [...phases.keys()].filter((id) => ffbbKey(clubTeams.find((t) => t.id === id)!) === ffbbKey(ct)).length;
      // « … - Phase 2 - Phase 2 » (U13, U15) : troisième championnat de l'équipe, donc phase 3
      phases.set(ct.id, Math.max(explicit || 0, before + 1));
    }
    const phaseOf = (t: FfbbClubTeam) => phases.get(t.id) ?? 1;
    const latestPhase = new Map<Team, number>(); // dernière phase du championnat où l'équipe est engagée
    const rankingPhase = new Map<Team, number>(); // phase dont le classement est affiché
    const ordered = [...clubTeams].sort((a, b) => Number(b.type === "DIV") - Number(a.type === "DIV") || phaseOf(a) - phaseOf(b));

    const siblingName = (engagementId: string) => {
      const sibling = clubTeams.find((t) => t.id === engagementId);
      return sibling && teams.find((t) => t.ffbbKey === ffbbKey(sibling))?.name;
    };

    for (const ct of ordered) {
      const key = ffbbKey(ct);
      // L'identifiant FFBB change à chaque saison (et parfois à chaque phase) : on retrouve donc
      // l'équipe par sa clé catégorie-sexe-numéro, ce qui conserve nom, coach, horaires et effectif.
      let team =
        teams.find((t) => t.ffbbId === ct.id) ??
        teams.find((t) => t.ffbbKey === key) ??
        teams.find((t) => !t.ffbbKey && t.ffbbUrl === ffbbUrl(ct.url_competition));
      // Équipe saisie à la main dans la même catégorie (mini-basket U9, U11…) : la FFBB prime,
      // l'équipe est reprise sous son nom FFBB en gardant coachs, horaires et effectif (pas de doublon)
      const manual = !team && teams.find((t) => !t.ffbbId && !t.ffbbKey && t.name === ct.categorie);
      if (manual) {
        team = manual;
        const name = defaultTeamName(ct);
        log(`FFBB : équipe « ${team.name} » reprise par la FFBB sous le nom « ${name} »`);
        team.name = name;
      }
      if (!team) {
        const name = defaultTeamName(ct);
        team = { slug: uniqueSlug(slugify(name), teams), name, category: ct.categorie === "SE" ? "Seniors" : "Jeunes", championship: "", trainings: [], players: [] };
        teams.push(team);
        log(`FFBB : nouvelle équipe ajoutée « ${name} »`);
      } else if (team.active === false) {
        log(`FFBB : « ${team.name} » est de nouveau engagée, réaffichée sur le site`);
      }
      const primary = !engaged.has(team);
      engaged.add(team);
      team.ffbbKey = key;
      team.active = true;

      const { rencontres, classement } = await getTeamPage(ct.url_competition);
      const own = rencontres.filter((r) => r.idEngagementEquipe1.id === ct.id || r.idEngagementEquipe2.id === ct.id);
      teamByEngagement.set(ct.id, team);
      for (const r of own) {
        const other = r.idEngagementEquipe1.id === ct.id ? r.idEngagementEquipe2 : r.idEngagementEquipe1;
        if (!other.nom?.trim() || /exempt/i.test(other.nom)) continue; // équipe exempte : pas de match ce jour-là
        const m = await toMatch(r, ct.id, team.slug, previous, names);
        m.competition = competitionLabel(ct, phaseOf(ct));
        // Deux équipes du club dans la même poule (U11-1 contre U11-2) : un match pour chacune
        const otherId = other.id;
        if (clubIds.has(otherId)) {
          m.id = `${m.id}-${team.slug}`;
          derbies.push([m, otherId]);
        }
        ffbbMatches.push(m);
      }
      matchCount.set(team.slug, (matchCount.get(team.slug) ?? 0) + own.length);

      // Phase suivante du championnat : son classement remplace celui de la phase précédente
      // dès que la FFBB l'a publié avec au moins un match joué par l'équipe
      if (ct.type === "DIV") latestPhase.set(team, Math.max(latestPhase.get(team) ?? 0, phaseOf(ct)));
      const nextPhase = !primary && ct.type === "DIV" && Number(classement.find((c) => c.idEngagement.id === ct.id)?.matchJoues) > 0;
      if (!primary && !nextPhase) {
        log(`FFBB : ${team.name} → ${own.length} match(s) en « ${ct.label} »`);
        continue;
      }
      rankingPhase.set(team, phaseOf(ct));
      team.ffbbId = ct.id;
      team.ffbbUrl = ffbbUrl(ct.url_competition);
      team.championship = championship(ct);

      const row = classement.find((c) => c.idEngagement.id === ct.id);
      if (row) {
        team.ranking = {
          position: Number(row.position),
          points: Number(row.points),
          played: Number(row.matchJoues),
          wins: Number(row.gagnes),
          losses: Number(row.perdus),
        };
      }

      // Classement complet de la poule : facultatif, on garde l'ancien s'il n'est pas lisible
      try {
        const standings = await getStandings(ct.url_competition);
        if (standings.length >= 2 && standings.some((s) => s.engagementId === ct.id)) {
          team.standings = [];
          for (const s of standings) team.standings.push({
            position: s.position,
            // Autre équipe du club dans la poule (U11-1 et U11-2) : son nom sur le site, comme dans le calendrier
            name: s.engagementId === ct.id ? club.name : (siblingName(s.engagementId) ?? labelName(s.label, names)),
            logo: s.logoId ? await localLogo(s.logoId) : undefined,
            points: s.points,
            played: s.played,
            wins: s.wins,
            losses: s.losses,
            scored: s.scored,
            conceded: s.conceded,
            diff: s.diff,
            isUs: s.engagementId === ct.id,
          });
        } else {
          log(`FFBB : classement complet illisible pour « ${team.name} », ancien classement conservé`);
        }
      } catch (err) {
        log(`FFBB : classement complet indisponible pour « ${team.name} » (${err instanceof Error ? err.message : err})`);
      }

      log(`FFBB : ${team.name} → ${own.length} match(s)${row ? `, ${row.position}e` : ""}${team.standings ? `, poule de ${team.standings.length}` : ""}`);
    }

    for (const [m, otherId] of derbies) {
      m.opponent = teamByEngagement.get(otherId)?.name ?? m.opponent;
      m.opponentLogo = "/img/logo-rond.svg";
    }

    // Adversaire sans logo (la FFBB n'en donne pas toujours, en phase 2 du mini-basket…) : logo du même club
    // déjà connu par un autre match ou un classement (« Surgères 2 » prend celui de « Surgères »)
    const clubOf = (name: string) =>
      name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+\d+$/, "").replace(/[^a-z0-9]+/g, " ").trim();
    const knownLogos = new Map<string, string>();
    const remember = (name: string, logo?: string) => {
      if (logo && !logo.includes("logo-rond") && !knownLogos.has(clubOf(name))) knownLogos.set(clubOf(name), logo);
    };
    for (const m of [...ffbbMatches, ...matches]) remember(m.opponent, m.opponentLogo);
    for (const t of teams) for (const s of t.standings ?? []) if (!s.isUs) remember(s.name, s.logo);
    for (const m of ffbbMatches) if (!m.opponentLogo) m.opponentLogo = knownLogos.get(clubOf(m.opponent));

    // Compétitions d'une équipe : le championnat devient « Phase 1 » quand une phase 2 existe ;
    // une seule compétition : pas de regroupement, l'étiquette est retirée
    // Nouvelle phase commencée sans classement publié : celui affiché est celui de la phase précédente
    for (const team of engaged) {
      if ((latestPhase.get(team) ?? 0) > (rankingPhase.get(team) ?? 0)) team.rankingPhase = rankingPhase.get(team);
      else delete team.rankingPhase;
    }

    for (const team of engaged) {
      const own = ffbbMatches.filter((m) => m.teamSlug === team.slug);
      const labels = new Set(own.map((m) => m.competition));
      for (const m of own) {
        if (labels.size < 2) delete m.competition;
        else if (m.competition === "Championnat" && [...labels].some((l) => l?.startsWith("Phase"))) m.competition = "Phase 1";
      }
    }

    // Match déjà connu lu sous un autre identifiant : la source FFBB change parfois sa numérotation
    // (« 200000014645960 » devenu « sc_200000003054630_15278750 »), l'écriture des adversaires (« Angoulins UBAC »
    // pour « Angoulins UBAC 2 ») et confond même deux équipes du club d'une même poule (U11-1 et U11-2).
    // Le planning des bénévoles et ses inscriptions sont rattachés à l'identifiant : le match connu garde donc
    // son identifiant, son équipe et son adversaire, et la nouvelle lecture n'apporte que l'horaire, le score et le lieu.
    // Il est reconnu le même jour, dans la même catégorie (U11-1 / U11-2), d'après l'adversaire et l'heure.
    const family = (slug: string) => slug.replace(/-\d+$/, "");
    const generic = new Set(["basket", "club", "ball", "saint", "sports", "sport", "foyer", "rural", "ctc", "union", "bc"]);
    const words = (s: string) => new Set(s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !generic.has(w)));
    const claimed = new Set(ffbbMatches.filter((m) => previous.has(m.id)).map((m) => m.id));
    for (const m of ffbbMatches) {
      if (previous.has(m.id)) continue;
      const mw = words(m.opponent);
      let best: { p: Match; score: number } | undefined;
      for (const p of previous.values()) {
        if (claimed.has(p.id) || family(p.teamSlug) !== family(m.teamSlug) || p.date.slice(0, 10) !== m.date.slice(0, 10)) continue;
        const opponent = [...words(p.opponent)].some((w) => mw.has(w));
        const time = p.date.slice(11, 16) === m.date.slice(11, 16);
        if (!opponent && !time) continue;
        const score = (opponent ? 4 : 0) + (time ? 2 : 0) + (p.teamSlug === m.teamSlug ? 1 : 0) + (p.home === m.home ? 1 : 0);
        if (!best || score > best.score) best = { p, score };
      }
      if (!best) continue;
      const p = best.p;
      claimed.add(p.id);
      const kept = { id: p.id, teamSlug: p.teamSlug, opponent: p.opponent, home: p.home, opponentLogo: p.opponentLogo, ffbbUrl: p.ffbbUrl, round: p.round };
      // Même club adverse lu avec un autre numéro d'équipe (« Stade Rochelais Basket 8 » devenu « … 3 ») :
      // la nouvelle lecture, qui donne explicitement le numéro, corrige l'ancienne
      const number = (s: string) => s.match(/\s(\d+)$/)?.[1];
      const renumbered = number(m.opponent) && number(p.opponent) && number(m.opponent) !== number(p.opponent)
        && [...words(p.opponent)].some((w) => mw.has(w)) && !m.opponentLogo?.startsWith("/img/logo-rond");
      // Match à venir de la même équipe contre un tout autre club : la FFBB a remplacé l'adversaire
      const replaced = p.teamSlug === m.teamSlug && p.home === m.home && m.date > new Date().toISOString()
        && ![...words(p.opponent)].some((w) => mw.has(w)) && !m.opponentLogo?.startsWith("/img/logo-rond");
      if (replaced) kept.opponentLogo = undefined;
      if (renumbered || replaced) Object.assign(kept, { opponent: m.opponent, opponentLogo: m.opponentLogo ?? kept.opponentLogo });
      Object.assign(m, Object.fromEntries(Object.entries(kept).filter(([, v]) => v !== undefined)));
      if (m.venue === UNKNOWN_VENUE && p.venue) m.venue = p.venue; // salle connue gardée si la source ne la donne plus
    }

    // Sécurité : la source FFBB renvoie parfois des poules incomplètes (service « dégradé ») ; un match connu
    // ne disparaît pas en cours de saison, donc les matchs déjà connus d'une équipe engagée et absents
    // de la lecture sont conservés tels quels, au lieu d'être effacés ou de bloquer toute la synchronisation.
    const readIds = new Set(ffbbMatches.map((m) => m.id));
    for (const team of engaged) {
      const kept = [...previous.values()].filter((m) => m.source === "ffbb" && m.teamSlug === team.slug && !readIds.has(m.id));
      if (!kept.length) continue;
      ffbbMatches.push(...kept);
      log(`FFBB : ${team.name} → ${kept.length} match(s) absent(s) de la source FFBB, conservé(s)`);
    }
    // Étiquettes de compétition homogènes par équipe : si certains matchs n'en ont pas (matchs conservés), aucune
    for (const team of engaged) {
      const own = ffbbMatches.filter((m) => m.teamSlug === team.slug);
      if (own.some((m) => !m.competition)) for (const m of own) delete m.competition;
    }

    // Équipes FFBB qui ne sont plus engagées : masquées du site (pas supprimées, elles reviennent si réengagées)
    for (const team of teams) {
      if (!team.ffbbId && !team.ffbbKey) continue; // équipes hors FFBB (loisirs…) : jamais touchées
      if (engaged.has(team)) continue;
      if (team.active !== false) log(`FFBB : « ${team.name} » n'est plus engagée, masquée du site`);
      team.active = false;
    }

    // Dédoublonnage (un même match peut apparaître deux fois si deux équipes du club s'affrontent)
    const unique = [...new Map(ffbbMatches.map((m) => [m.id, m])).values()];
    const manual = matches.filter((m) => m.source !== "ffbb");
    const merged = [...manual, ...unique].sort((a, b) => a.date.localeCompare(b.date));

    await writeJson("teams.json", teams);
    await writeJson("matches.json", merged);

    Object.assign(status, { lastSuccess: status.lastAttempt, error: undefined, teams: clubTeams.length, matches: unique.length });
    log(`FFBB : synchronisation terminée (${unique.length} matchs)`);
  } catch (err) {
    status.error = err instanceof Error ? err.message : String(err);
    log(`FFBB : échec de la synchronisation, données conservées. ${status.error}`);
  }

  await writeJson(STATUS_FILE, status);
  return status;
}

async function toMatch(
  r: FfbbRencontre,
  teamId: string,
  teamSlug: string,
  previous: Map<string, Match>,
  names: Record<string, string>,
): Promise<Match> {
  const id = `ffbb-${r.id}`;
  const home = r.idEngagementEquipe1.id === teamId;
  const opponent = home ? r.idEngagementEquipe2 : r.idEngagementEquipe1;

  const s1 = Number(r.resultatEquipe1);
  const s2 = Number(r.resultatEquipe2);
  const played = r.joue && r.resultatEquipe1 !== null && r.resultatEquipe2 !== null && !Number.isNaN(s1) && !Number.isNaN(s2);

  return {
    id,
    teamSlug,
    date: r.date_rencontre.slice(0, 19),
    opponent: teamName(opponent, names),
    home,
    venue: await venueFor(r, home, previous.get(id), names),
    ...(played ? { score: home ? { us: s1, them: s2 } : { us: s2, them: s1 } } : {}),
    source: "ffbb",
    round: Number(r.numeroJournee) || undefined,
    opponentLogo: opponent.idOrganisme?.logo?.id ? await localLogo(opponent.idOrganisme.logo.id) : undefined,
    ffbbUrl: ffbbUrl(r.url_competition),
  };
}

// Salle d'un match à domicile tant que la FFBB ne l'a pas indiquée : la salle principale du club
const HOME_VENUE = "Gymnase intercommunal Bel Air, Marans";
const UNKNOWN_VENUE = "Salle à confirmer";

async function venueFor(r: FfbbRencontre, home: boolean, prev: Match | undefined, names: Record<string, string>): Promise<string> {
  const fallback = home ? HOME_VENUE : UNKNOWN_VENUE;
  if (prev?.venue === UNKNOWN_VENUE) prev = { ...prev, venue: "" };
  const daysAway = (new Date(r.date_rencontre).getTime() - Date.now()) / 86_400_000;
  const needsRefresh = !r.joue && daysAway >= 0 && daysAway <= VENUE_REFRESH_DAYS;
  if (prev?.venue && prev.date === r.date_rencontre.slice(0, 19) && !needsRefresh) return prev.venue;

  const salle = await getMatchSalle(r.id); // le lien ne contient pas toujours le match (compétition sans code)
  if (!salle?.nom) return prev?.venue || fallback;
  const nom = prettify(salle.nom, names);
  if (prev?.venue.startsWith(`${nom},`)) return prev.venue; // même salle : garde la ville déjà bien écrite
  const city = salle.adresse.match(/\d{5}\s+(.+)$/)?.[1] ?? salle.adresse;
  return city ? `${nom}, ${cityName(city, names)}` : nom;
}
