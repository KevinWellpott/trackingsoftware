// Suchbegriffe — die Regeln, ohne Datenbank. Geteilt von der globalen Suche
// (src/app/actions/search.ts) und der Suche in „Heute“
// (src/app/actions/nachfassSuche.ts, src/components/nachfassen/NachfassEingang.tsx).
//
// Eigene Datei, weil eine "use server"-Datei nur async-Funktionen ausführen
// darf — reine Helfer müssen woanders liegen, sonst schreibt jede Suche ihre
// eigene Fassung und die beiden laufen auseinander.

/** Mehr als vier UND-verknüpfte Token grenzen nicht mehr sinnvoll ein. */
export const MAX_TOKENS = 4;

/**
 * Suchbegriff in Token zerlegen: Jedes Token muss vorkommen, jedes darf in
 * einer anderen Spalte stehen („Mueller GmbH“ = Name + Firma).
 */
export function tokenize(q: string): string[] {
  return q.split(/\s+/).filter(Boolean).slice(0, MAX_TOKENS);
}

/** LIKE-Wildcards entschärfen (`%`, `_`, `\`). */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/** Für den Transport in einem PostgREST-`or()`: in Anführungszeichen, `"`/`\` verdoppelt. */
function transport(like: string): string {
  return `"${like.replace(/["\\]/g, (m) => `\\${m}`)}"`;
}

/**
 * Suchbegriff zu einem sicheren `ilike`-Wert für einen PostgREST-`or()`.
 *
 * Zwei Ebenen müssen entschärft werden:
 * 1. `%`, `_` und `\` sind LIKE-Wildcards — sonst sucht „50%“ nach allem.
 * 2. Komma und Klammer trennen den or()-Ausdruck. Ein Begriff wie
 *    „Mueller, GmbH“ würde den Filter sonst in zwei zerreißen. Der Wert
 *    wandert deshalb in Anführungszeichen; darin sind Trennzeichen literal.
 *
 * Reihenfolge ist wichtig: erst LIKE, dann Transport. Die vom ersten Schritt
 * eingefügten Backslashes werden dabei bewusst noch einmal verdoppelt —
 * PostgREST entfernt genau eine Ebene wieder.
 */
export function likeValue(q: string): string {
  return transport(`%${escapeLike(q)}%`);
}

/** Ein Token gegen eine Spaltengruppe: `name.ilike.X,company.ilike.X`. */
export function columnGroup(columns: string[], token: string): string {
  const like = likeValue(token);
  return columns.map((c) => `${c}.ilike.${like}`).join(",");
}

/** Sieht der Begriff nach einer Telefonnummer aus? Nur Ziffern und übliche Trenner. */
const PHONE_SHAPE = /^\+?[\d\s()/.-]+$/;

/**
 * Telefonnummer-Varianten für die Suche.
 *
 * Der Import normalisiert Nummern auf reine Ziffern mit optionalem führenden
 * `+` (`normalizePhone` in src/lib/phone-csv.ts). Wer „0170 12 34“ tippt, sucht
 * roh also nie eine gespeicherte „+4917012 34“. Deshalb dieselbe Regel auf den
 * Suchbegriff anwenden und die gängigen Präfix-Formen mitprobieren.
 *
 * Das `+` fällt in allen Varianten bewusst weg: gesucht wird per `%…%`, und
 * „4917012“ trifft sowohl „+4917012“ als auch „004917012“.
 */
export function phoneSearchTerms(q: string): string[] {
  if (!PHONE_SHAPE.test(q)) return [];
  const digits = q.replace(/\D/g, "");
  if (digits.length < 4) return [];

  const terms = new Set<string>([digits]);
  if (digits.startsWith("0049")) terms.add(`0${digits.slice(4)}`); // 0049170… -> 0170…
  if (digits.startsWith("00")) terms.add(digits.slice(2)); // 0049170… -> 49170…
  else if (digits.startsWith("0")) terms.add(`49${digits.slice(1)}`); // 0170… -> 49170…
  if (digits.startsWith("49")) terms.add(`0${digits.slice(2)}`); // 49170… -> 0170…
  return [...terms];
}

// ── Umlaute und Sonderzeichen ──────────────────────────────────────────────
//
// Anlass: „Ömer Hüseyin“ war nicht zu finden, wer „Omer Huseyin“ tippte —
// und umgekehrt. Namen kommen in diesem Bestand in allen Schreibweisen vor
// (Import, Handeingabe, Handy-Tastatur ohne Umlaute). Die Suche behandelt
// deshalb ü = u = ue, ö = o = oe, ä = a = ae, ß = ss und die türkischen
// Buchstaben (ş, ç, ğ, ı) wie ihre Grundform.

/**
 * Ein Text in seiner Vergleichsform: klein, ohne Akzente, Umlaut-Umschreibung
 * (ue/oe/ae) auf den Grundbuchstaben. Auf BEIDE Seiten angewandt — dass
 * „Manuel“ dabei zu „manel“ wird, schadet nicht, weil der Suchbegriff
 * dieselbe Behandlung bekommt.
 */
export function falten(s: string): string {
  return s
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ae/g, "a")
    .replace(/oe/g, "o")
    .replace(/ue/g, "u");
}

/**
 * Passt ein Datensatz zum Suchbegriff? Jedes Token muss (in Vergleichsform)
 * irgendwo in den Feldern vorkommen. Telefonnummern zusätzlich ziffernweise,
 * mit denselben Präfix-Varianten wie in der Datenbank-Suche.
 */
export function passtZuSuche(q: string, felder: (string | null | undefined)[], telefone: (string | null | undefined)[] = []): boolean {
  const roh = q.trim();
  if (!roh) return false;
  const nummern = phoneSearchTerms(roh);
  if (nummern.length > 0) {
    const ziffern = telefone.filter(Boolean).map((t) => t!.replace(/\D/g, ""));
    if (ziffern.some((z) => nummern.some((n) => z.includes(n)))) return true;
  }
  const heu = falten(felder.filter(Boolean).join(" "));
  return tokenize(falten(roh)).every((t) => heu.includes(t));
}

/** Buchstaben, die in diesem Bestand auch mit Akzent vorkommen. */
const MEHRDEUTIG = /[aousgicäöüşçğıİ]/i;

/**
 * Das LOCKERE Muster eines Tokens für die Datenbank: jeder Buchstabe, der
 * auch mit Akzent geschrieben sein kann, wird zu `_` (genau ein Zeichen),
 * ein Umlaut und seine Umschreibung (ü, ue) zu `%`. „huseyin“ trifft so
 * „Hüseyin“, „Müller“ trifft „Mueller“.
 *
 * Das Muster ist bewusst zu weit — es holt Kandidaten, entschieden wird
 * danach in JS über `passtZuSuche` (dieselbe Regel wie in der Seite). Kurze
 * Token (unter drei Zeichen) bekommen kein lockeres Muster: „om“ als `_m`
 * träfe beinahe jede Zeile.
 */
export function lockeresMuster(token: string): string | null {
  if (token.length < 3 || !MEHRDEUTIG.test(token)) return null;
  let like = "";
  const s = token.toLowerCase();
  for (let i = 0; i < s.length; i += 1) {
    const zwei = s.slice(i, i + 2);
    if (zwei === "ae" || zwei === "oe" || zwei === "ue") {
      like += "%";
      i += 1;
      continue;
    }
    const c = s[i];
    if (c === "ä" || c === "ö" || c === "ü" || c === "ß") like += "%";
    else if (MEHRDEUTIG.test(c)) like += "_";
    else like += escapeLike(c);
  }
  return transport(`%${like}%`);
}

/**
 * Ein Token gegen eine Spaltengruppe — genau UND locker. Ergibt eine
 * ODER-Gruppe für einen PostgREST-`or()`.
 */
export function columnGroupLocker(columns: string[], token: string): string {
  const werte = [likeValue(token), lockeresMuster(token)].filter((v): v is string => Boolean(v));
  return columns.flatMap((c) => werte.map((w) => `${c}.ilike.${w}`)).join(",");
}
