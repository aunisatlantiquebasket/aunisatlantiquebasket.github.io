// Lecture des données FFBB via l'API REST publique ffbb-api.desimone.fr.
// Depuis fin septembre 2026, competitions.ffbb.com bloque les robots (protection anti-robot) :
// ce service indépendant et non officiel (https://github.com/nickdesi/ffbb-data-client) relaie
// les flux de données de la FFBB. Les fonctions renvoient les mêmes structures que client.ts,
// si bien que la synchronisation (sync.ts) ne dépend pas de la source utilisée.

import { club } from "../config.js";
import type { FfbbClassement, FfbbClubTeam, FfbbEngagementRef, FfbbRencontre, FfbbSalle, FfbbStandingRow } from "./client.js";

const API_URL = "https://ffbb-api.desimone.fr/api/v1";
// Depuis le 22 décembre 2026, ce service est privé : il faut une clé, à demander à son auteur.
// Elle n'est jamais écrite dans le dépôt : secret GitHub FFBB_API_KEY (démarche dans le README).
const API_KEY = process.env.FFBB_API_KEY?.trim() ?? "";
const USER_AGENT = "AAB-site-sync/1.0 (site du club Aunis Atlantique Basket)";

interface ApiTeam {
  engagement_id: string;
  team_number: string;
  competition: string; // "Départementale masculine U13"
  poule_id: string;
}
interface ApiMatch {
  ffbbMatchId: string;
  opponent?: string; // "MARSILLY - 2"
  opponentLogo?: string | null; // "/api/v1/assets/{id du logo}"
  location: string; // "GYMNASE MUNICIPAL, Rue du Stade, 17700 SURGERES"
  pouleId?: string;
  dateISO?: string; // "2027-01-09"
  numeroEquipe?: string;
}
interface ApiCompetition {
  code: string; // "DMU13"
  sexe: string; // "Masculin", "Féminin"
  type_competition: string; // "Championnat", "Coupe"…
  poules?: { id: string; nom: string }[];
}
interface ApiEngagement {
  id: string;
  nom: string;
  numero_equipe: string; // "" pour l'équipe 1
}
interface ApiClassement {
  id_engagement: ApiEngagement; // parfois null dans les données brutes (filtré par loadPoule)
  position: number;
  points: number;
  match_joues: number;
  gagnes: number;
  perdus: number;
  paniers_marques: number;
  paniers_encaisses: number;
  difference: number;
  organisme_logo_id: string | null;
}
/** Ligne de classement au format de l'API depuis fin novembre 2026 (noms de champs en camelCase,
 *  sans numéro d'équipe ni logo ; en phase 2, identifiants provisoires « meili_… ») */
interface ApiClassementV2 {
  idEngagement: { id: string; nom: string } | null;
  position: number;
  points: number;
  matchJoues: number;
  gagnes: number;
  perdus: number;
  paniersMarques: number;
  paniersEncaisses: number;
  difference: number;
}
interface ApiRencontre {
  id: string;
  logoEquipe1?: string; // id du logo du club, parfois vide
  logoEquipe2?: string;
  numeroJournee: string;
  resultatEquipe1: string | null;
  resultatEquipe2: string | null;
  joue: number | boolean;
  nomEquipe1: string; // "SAUJON BASKET CLUB - 2"
  nomEquipe2: string;
  date_rencontre: string;
}
interface ApiPoule {
  nom?: string; // "Poule A"
  rencontres: ApiRencontre[];
  classements: ApiClassement[];
}
type RawPoule = { nom?: string; rencontres?: ApiRencontre[]; classements?: (ApiClassement | ApiClassementV2)[] };

async function get<T>(path: string): Promise<T> {
  // Sans clé, le service refuse tout : inutile de le solliciter
  if (!API_KEY) throw new Error("clé d'accès FFBB_API_KEY absente (voir le README)");
  // Le service renvoie parfois des erreurs passagères (502…) : jusqu'à 4 essais espacés
  for (let attempt = 1; ; attempt++) {
    // Sans paramètre, le relais sert une copie gardée en cache plusieurs jours : les équipes et calendriers
    // nouvellement publiés n'apparaissaient pas. « refresh=1 » demande la version à jour, seulement pour la liste
    // des équipes et des matchs du club (deux demandes par synchronisation), pour ménager le relais.
    const fresh = path.startsWith("/club/") ? (path.includes("?") ? "&" : "?") + "refresh=1" : "";
    const res = await fetch(API_URL + path + fresh, {
      headers: { "User-Agent": USER_AGENT, "X-API-Key": API_KEY },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) return (await res.json()) as T;
    if (res.status === 401 || res.status === 403) throw new Error(`API FFBB : clé FFBB_API_KEY refusée (HTTP ${res.status})`);
    if (res.status < 500 || attempt === 4) throw new Error(`API FFBB : HTTP ${res.status} sur ${path}`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 5_000));
  }
}

// Données de la synchronisation en cours, rechargées à chaque appel de getClubTeams
let comitePath = ""; // "/ligues/naq/comites/0017" (pour les liens vers competitions.ffbb.com)
let teamsByPath = new Map<string, { pouleId: string; code: string; engagementId: string; number: string }>();
let venues = new Map<string, string>();
let opponentLogos = new Map<string, string>(); // id du match → id du logo de l'adversaire
// Un même match s'appelle "sc_16155861" dans la liste du club et "sc_200000003069119_16155861" dans sa poule
// Les matchs de la liste du club et ceux de la poule n'ont pas toujours le même identifiant
// ("200000015120001" d'un côté, "sc_200000003072591_16160001" de l'autre) : le match de la poule
// est alors relié à celui du club par la poule et le jour (voir linkClubMatches)
let aliases = new Map<string, string>();
let clubMatches: ApiMatch[] = [];
const matchKey = (id: string) => {
  const key = id.split("_").pop() ?? id;
  return aliases.get(key) ?? key;
};
let opponentLabels = new Map<string, string>(); // id du match → libellé de l'adversaire dans la liste du club
let poules = new Map<string, Promise<ApiPoule>>();

function loadPoule(id: string): Promise<ApiPoule> {
  let p = poules.get(id);
  if (!p) poules.set(id, (p = get<RawPoule>(`/poule/${id}`).then((poule) => normalizePoule(poule, id))));
  return p;
}

const simplify = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
/** "CIRE SPORTS - 2" → ["CIRE SPORTS", "2"] ; "SURGERES" → ["SURGERES", ""] */
const splitLabel = (label: string): [string, string] => {
  const m = label.match(/^(.*\S)\s+-\s+(\d+)$/);
  return m ? [m[1], m[2]] : [label, ""];
};

/**
 * Libellé d'équipe ramené à la forme habituelle "NOM - 2". Certaines poules (phase 2 du mini-basket…)
 * écrivent "Saujon Basket Club 3 U11" : catégorie retirée, numéro d'équipe (un seul chiffre) détaché.
 */
function cleanLabel(label: string): string {
  const clean = label.replace(/\s+/g, " ").trim();
  // Forme habituelle, en majuscules ("CIRE SPORTS - 2", "ST CLEMENT BASKET 17") : inchangée
  if (clean === clean.toUpperCase() || / - \d+$/.test(clean)) return clean;
  // En majuscules comme les autres libellés, pour la même mise en forme ("ST AGNANT" → « Saint-Agnant »)
  return clean.replace(/\sU\d{1,2}$/, "").replace(/^(.*\S) ([2-9])$/, "$1 - $2").toUpperCase();
}

/**
 * Classement ramené à un seul format, quel que soit celui de l'API (l'ancien, ou le nouveau sans numéro
 * d'équipe ni logo). Numéro et logo de chaque équipe sont alors retrouvés dans les rencontres de la poule,
 * et nos équipes reconnues à leur nom quand l'identifiant fourni est provisoire.
 * Les lignes de classement sans équipe (engagement retiré…) sont ignorées.
 */
function normalizePoule(poule: RawPoule, pouleId: string): ApiPoule {
  const rencontres = (poule.rencontres ?? []).map((r) => ({ ...r, nomEquipe1: cleanLabel(r.nomEquipe1 ?? ""), nomEquipe2: cleanLabel(r.nomEquipe2 ?? "") }));
  const rows = poule.classements ?? [];
  const old = rows.filter((c): c is ApiClassement => "id_engagement" in c && Boolean(c.id_engagement));
  if (old.length) return { nom: poule.nom, rencontres, classements: old };

  // Libellés des équipes dans les rencontres ("CIRE SPORTS - 2") et logo de chacune
  const labels = new Set<string>();
  const logos = new Map<string, string>();
  for (const r of rencontres) {
    for (const [label, logo] of [[r.nomEquipe1, r.logoEquipe1], [r.nomEquipe2, r.logoEquipe2]] as const) {
      if (!label?.trim()) continue;
      labels.add(label);
      if (logo) logos.set(label, logo);
    }
  }
  const ours = [...teamsByPath.values()].filter((t) => t.pouleId === pouleId);
  const clubName = simplify(club.name);

  const classements: ApiClassement[] = [];
  for (const c of rows as ApiClassementV2[]) {
    if (!c.idEngagement?.id) continue;
    const [nom, numberInName] = splitLabel(cleanLabel(c.idEngagement.nom));
    let id = c.idEngagement.id;
    let number = numberInName;
    const mine = ours.find((t) => t.engagementId === id);
    if (mine) number = mine.number;
    else if (simplify(nom) === clubName && ours.length === 1) {
      // Identifiant provisoire (phase 2) : notre seule équipe de la poule
      id = ours[0].engagementId;
      number = ours[0].number;
    } else if (!number) {
      // Numéro retrouvé dans les rencontres, s'il n'y a qu'une équipe de ce club dans la poule
      const same = [...labels].filter((l) => simplify(splitLabel(l)[0]) === simplify(nom));
      if (same.length === 1) number = splitLabel(same[0])[1];
    }
    const label = number && number !== "1" ? `${nom} - ${number}` : nom;
    const logo = logos.get(label) ?? logos.get(`${nom} - ${number || "1"}`) ?? null;
    classements.push({
      id_engagement: { id, nom, numero_equipe: number === "1" ? "" : number },
      position: c.position,
      points: c.points,
      match_joues: c.matchJoues,
      gagnes: c.gagnes,
      perdus: c.perdus,
      paniers_marques: c.paniersMarques,
      paniers_encaisses: c.paniersEncaisses,
      difference: c.difference,
      organisme_logo_id: logo,
    });
  }
  return { nom: poule.nom, rencontres, classements: fixMergedTeams(classements, rencontres) };
}

/**
 * Deux équipes d'un même club dans la poule (U11-1 et U11-2) : la source les confond parfois et donne à l'une
 * les chiffres de l'autre (mêmes points, mêmes paniers). Le classement est alors recalculé à partir des scores
 * des rencontres (victoire 2 points, défaite 1, forfait 0 ; puis différence de paniers). S'il ne retrouve pas
 * les matchs joués de chaque équipe, le classement de la source est gardé.
 */
function fixMergedTeams(rows: ApiClassement[], rencontres: ApiRencontre[]): ApiClassement[] {
  const stats = (c: ApiClassement) => [c.points, c.match_joues, c.paniers_marques, c.paniers_encaisses].join("|");
  const merged = rows.some((a, i) =>
    rows.some((b, j) => j > i && simplify(a.id_engagement.nom) === simplify(b.id_engagement.nom) && stats(a) === stats(b) && a.match_joues > 0),
  );
  if (!merged) return rows;

  const key = (nom: string, number: string) => `${simplify(nom)}|${number || "1"}`;
  const table = new Map(rows.map((c) => [key(c.id_engagement.nom, c.id_engagement.numero_equipe), { played: 0, wins: 0, losses: 0, points: 0, scored: 0, conceded: 0 }]));
  for (const r of rencontres) {
    const s1 = Number(r.resultatEquipe1);
    const s2 = Number(r.resultatEquipe2);
    if (!r.joue || r.resultatEquipe1 == null || r.resultatEquipe2 == null || Number.isNaN(s1) || Number.isNaN(s2) || s1 === s2) continue;
    const t1 = table.get(key(...splitLabel(r.nomEquipe1)));
    const t2 = table.get(key(...splitLabel(r.nomEquipe2)));
    if (!t1 || !t2) return rows; // équipe non reconnue : on ne devine pas
    const forfeit = (s1 === 20 && s2 === 0) || (s1 === 0 && s2 === 20);
    for (const [t, us, them] of [[t1, s1, s2], [t2, s2, s1]] as const) {
      t.played++;
      t.scored += us;
      t.conceded += them;
      if (us > them) (t.wins++, (t.points += 2));
      else (t.losses++, (t.points += forfeit ? 0 : 1));
    }
  }
  const fixed = rows.map((c) => {
    const t = table.get(key(c.id_engagement.nom, c.id_engagement.numero_equipe))!;
    return { ...c, points: t.points, match_joues: t.played, gagnes: t.wins, perdus: t.losses, paniers_marques: t.scored, paniers_encaisses: t.conceded, difference: t.scored - t.conceded };
  });
  if (fixed.some((c) => c.match_joues === 0) && rows.some((c) => c.match_joues > 0 && fixed.find((f) => f.id_engagement.id === c.id_engagement.id)?.match_joues === 0)) return rows;
  fixed.sort((a, b) => b.points - a.points || b.difference - a.difference || b.paniers_marques - a.paniers_marques);
  return fixed.map((c, i) => ({ ...c, position: i + 1 }));
}

/** Compétition (code, sexe, type) qui contient la poule, retrouvée par le moteur de recherche */
async function findCompetition(label: string, pouleId: string): Promise<ApiCompetition | undefined> {
  const results = await get<{ index_uid: string; hits?: ApiCompetition[] }[]>(`/search?query=${encodeURIComponent(label)}`);
  const hits = results.find((r) => r.index_uid === "ffbbserver_competitions")?.hits ?? [];
  return hits.find((c) => c.poules?.some((p) => p.id === pouleId));
}

/** Compétition déduite de son libellé : "Coupe 17 Michel Château - Seniors Masculins - 1/16ème de Finale" */
function competitionFromLabel(label: string): ApiCompetition {
  return {
    code: "",
    sexe: /f[ée]minin/i.test(label) ? "Féminin" : /masculin/i.test(label) ? "Masculin" : "",
    type_competition: /^coupe|troph[ée]e/i.test(label) ? "Coupe" : "Championnat",
  };
}

/** Libellé d'une équipe tel qu'écrit dans les rencontres : "SAUJON BASKET CLUB - 2" */
const engagementLabel = (e: ApiEngagement) => (e.numero_equipe && e.numero_equipe !== "1" ? `${e.nom} - ${e.numero_equipe}` : e.nom);

export async function getClubTeams(clubPath: string, organismeId: string): Promise<FfbbClubTeam[]> {
  comitePath = clubPath.replace(/\/clubs\/.*$/, "");
  teamsByPath = new Map();
  poules = new Map();

  const [{ teams }, { matches }] = await Promise.all([
    get<{ teams: ApiTeam[] }>(`/club/${organismeId}/teams`),
    get<{ matches: ApiMatch[] }>(`/club/${organismeId}/matches`),
  ]);
  clubMatches = matches;
  aliases = new Map();
  venues = new Map(matches.map((m) => [matchKey(m.ffbbMatchId), m.location]));
  opponentLabels = new Map(matches.flatMap((m) => (m.opponent ? [[matchKey(m.ffbbMatchId), cleanLabel(m.opponent)] as [string, string]] : [])));
  opponentLogos = new Map(matches.flatMap((m) => (m.opponentLogo ? [[matchKey(m.ffbbMatchId), m.opponentLogo.split("/").pop()!] as [string, string]] : [])));

  const result: FfbbClubTeam[] = [];
  for (const t of teams) {
    // Certaines compétitions (coupes départementales…) sont absentes du moteur de recherche :
    // on déduit alors sexe et type du libellé, plutôt que de bloquer toute la synchronisation.
    const comp = (await findCompetition(t.competition, t.poule_id)) ?? competitionFromLabel(t.competition);
    const url = `${clubPath}/equipes/${t.engagement_id}`;
    teamsByPath.set(url, { pouleId: t.poule_id, code: comp.code, engagementId: t.engagement_id, number: t.team_number || "1" });
    result.push({
      id: t.engagement_id,
      numeroEquipe: t.team_number || "1",
      categorie: t.competition.match(/\bU\d+\b/)?.[0] ?? "SE",
      // Les compétitions mixtes (mini-basket…) sont annoncées « Masculin » par l'API : on se fie au libellé
      sexe: /mixte/i.test(t.competition) ? "X" : /^f/i.test(comp.sexe) ? "F" : /^m/i.test(comp.sexe) ? "M" : comp.sexe,
      label: t.competition,
      competition: comp.code,
      // Compétition absente du moteur de recherche (phase 2…) : nom de la poule lu dans la poule elle-même
      poule: comp.poules?.find((p) => p.id === t.poule_id)?.nom ?? (await loadPoule(t.poule_id).catch(() => undefined))?.nom ?? "",
      phase: "",
      position: "",
      points: "",
      type: comp.type_competition === "Championnat" ? "DIV" : comp.type_competition,
      url_competition: url,
    });
  }
  return result;
}

function teamInfo(teamPath: string) {
  const info = teamsByPath.get(teamPath);
  if (!info) throw new Error(`API FFBB : équipe inconnue ${teamPath}`);
  return info;
}

/** Relie les rencontres de la poule jouées par le club aux matchs de la liste du club : même poule, même jour */
function linkClubMatches(poule: ApiPoule, pouleId: string, isClub: (label: string) => boolean): void {
  const known = new Set(clubMatches.map((m) => m.ffbbMatchId.split("_").pop()));
  for (const r of poule.rencontres) {
    const key = r.id.split("_").pop() ?? r.id;
    if (known.has(key) || aliases.has(key)) continue;
    const side = [r.nomEquipe1, r.nomEquipe2].find((l) => l && isClub(l));
    if (!side) continue;
    const number = splitLabel(side)[1] || "1";
    const day = r.date_rencontre.slice(0, 10);
    const found = clubMatches.filter((m) => m.pouleId === pouleId && m.dateISO?.slice(0, 10) === day);
    const same = found.length > 1 ? found.filter((m) => (m.numeroEquipe || "1") === number) : found;
    if (same.length === 1) aliases.set(key, same[0].ffbbMatchId.split("_").pop()!);
  }
}

export async function getTeamPage(teamPath: string): Promise<{ rencontres: FfbbRencontre[]; classement: FfbbClassement[] }> {
  const { pouleId, code } = teamInfo(teamPath);
  // Équipes du club engagées dans cette poule, par numéro ("1", "2"…)
  const ourByNumber = new Map([...teamsByPath.values()].filter((t) => t.pouleId === pouleId).map((t) => [t.number, t.engagementId]));
  const poule = await loadPoule(pouleId);
  const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
  linkClubMatches(poule, pouleId, (label) => normalize(splitLabel(label)[0]) === normalize(club.name));

  // Les rencontres ne donnent que le nom des équipes : on les relie aux engagements du classement
  const byLabel = new Map(poule.classements.map((c) => [engagementLabel(c.id_engagement), c]));
  const ref = (label: string): FfbbEngagementRef => {
    const c = byLabel.get(label);
    const m = label.match(/^(.*) - (\d+)$/);
    // Poule sans classement publié (mini-basket…) : notre équipe est reconnue à son nom et son numéro
    // (seule équipe du club dans la poule : reconnue même si son numéro n'est pas écrit, "AUNIS ATLANTIQUE BASKET" pour l'équipe 2)
    const isClub = !c && normalize(m?.[1] ?? label) === normalize(club.name);
    const ours = isClub ? (ourByNumber.get(m?.[2] ?? "1") ?? (ourByNumber.size === 1 ? [...ourByNumber.values()][0] : undefined)) : undefined;
    return {
      id: c?.id_engagement.id ?? ours ?? label,
      nom: c?.id_engagement.nom ?? m?.[1] ?? label,
      numeroEquipe: c?.id_engagement.numero_equipe || m?.[2] || "1",
      idOrganisme: c?.organisme_logo_id ? { id: "", logo: { id: c.organisme_logo_id } } : undefined,
    };
  };

  // Logo de l'adversaire sans classement publié (phase 2, mini-basket…) : repris de la liste des matchs du club
  const withLogo = (e: FfbbEngagementRef, matchId: string): FfbbEngagementRef => {
    const logo = opponentLogos.get(matchKey(matchId));
    return e.idOrganisme || !logo || [...ourByNumber.values()].includes(e.id) ? e : { ...e, idOrganisme: { id: "", logo: { id: logo } } };
  };

  // Adversaire écrit sans son numéro dans la poule ("MARSILLY") : numéro repris de la liste des matchs du club ("MARSILLY - 2")
  const withNumber = (label: string, matchId: string): string => {
    const known = opponentLabels.get(matchKey(matchId));
    if (!known) return label;
    const [name, number] = splitLabel(label);
    const [knownName, knownNumber] = splitLabel(known);
    if (!number) return knownNumber && normalize(knownName) === normalize(name) ? known : label;
    // Même équipe écrite autrement ("ST ROGATIEN FOYER RURAL - 3" pour "SAINT ROGATIEN BASKET CLUB - 3") :
    // même numéro et un mot distinctif en commun, le nom officiel de la liste du club est gardé
    const generic = new Set(["SAINT", "SAINTE", "BASKET", "CLUB", "BALL", "SPORTS", "FOYER", "RURAL", "UNION"]);
    const words = (s: string) => normalize(s).split(/[^A-Z]+/).filter((w) => w.length >= 4 && !generic.has(w));
    return knownNumber === number && words(knownName).some((w) => words(name).includes(w)) ? known : label;
  };

  const rencontres = poule.rencontres.map((r) => ({
    id: r.id,
    date_rencontre: r.date_rencontre,
    joue: Boolean(r.joue),
    numeroJournee: r.numeroJournee,
    // Score absent : null, parfois écrit "None" par l'API
    resultatEquipe1: r.resultatEquipe1 === "None" ? null : r.resultatEquipe1,
    resultatEquipe2: r.resultatEquipe2 === "None" ? null : r.resultatEquipe2,
    // Sans code de compétition, le lien du match renvoie vers la page de l'équipe
    url_competition: code ? `${comitePath}/competitions/${code.toLowerCase()}/match/${r.id}` : teamPath,
    idEngagementEquipe1: withLogo(ref(withNumber(r.nomEquipe1, r.id)), r.id),
    idEngagementEquipe2: withLogo(ref(withNumber(r.nomEquipe2, r.id)), r.id),
  }));
  const classement = poule.classements.map((c) => ({
    idEngagement: { id: c.id_engagement.id },
    position: String(c.position),
    points: String(c.points),
    matchJoues: String(c.match_joues),
    gagnes: String(c.gagnes),
    perdus: String(c.perdus),
  }));
  return { rencontres, classement };
}

export async function getStandings(teamPath: string): Promise<FfbbStandingRow[]> {
  const poule = await loadPoule(teamInfo(teamPath).pouleId);
  return poule.classements
    .map((c) => ({
      engagementId: c.id_engagement.id,
      position: c.position,
      label: engagementLabel(c.id_engagement),
      logoId: c.organisme_logo_id ?? undefined,
      points: c.points,
      played: c.match_joues,
      wins: c.gagnes,
      losses: c.perdus,
      scored: c.paniers_marques,
      conceded: c.paniers_encaisses,
      diff: c.difference,
    }))
    .sort((a, b) => a.position - b.position);
}

/** Salle d'un match du club : "GYMNASE MUNICIPAL, Rue du Stade, 17700 SURGERES" */
export async function getMatchSalle(matchPath: string): Promise<FfbbSalle | undefined> {
  const location = venues.get(matchKey(matchPath.split("/").pop() ?? ""));
  if (!location) return undefined;
  const i = location.indexOf(",");
  if (i >= 0) return { nom: location.slice(0, i).trim(), adresse: location.slice(i + 1).trim() };
  // Sans virgule : "GYMNASE INTERCOMMUNAL BEL AIR Rue de Bel-air 17230 Marans", le nom s'arrête à la rue ou au code postal
  const m = location.match(/^(.*?)\s+((?:\d+\s*(?:bis|ter)?,?\s+)?(?:rue|avenue|av\.?|chemin|route|all[ée]e|boulevard|bd|place|impasse|quai|cours|esplanade|square|rond-point|lieu-dit|zone|za|zi|parc)\b.*|\d{5}\s.*)$/i);
  return m ? { nom: m[1].trim(), adresse: m[2].trim() } : { nom: location.trim(), adresse: "" };
}
