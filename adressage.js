/* =========================================================
   Sédix · moteur d'adressage
   Applique les règles du document technique « Système d'adressage Sédix » :
   - adresse en 4 lignes (norme UPU S42) : destinataire / numéro + rue / quartier / code postal + commune ;
   - code postal à 5 chiffres : province, commune, arrondissement, zone (01 à 99) ;
   - numérotation métrique : numéro = distance en mètres depuis le début de la rue,
     pairs à droite, impairs à gauche (dans le sens de la rue) ;
   - repli sur l'adresse numérique Sédix (Zone · Secteur · N°) quand aucune rue n'est connue.
   Données : donnees/estuaire.json (rues et quartiers de l'Estuaire, outils/donnees_estuaire.py)
   et donnees/communes_gabon.json (les communes et codes postaux des 9 provinces, outils/communes_gabon.py).
   Hors des zones de l'Estuaire, l'adresse prend le code postal de la commune la plus proche (sans rue ni quartier).
   Fonctionne dans le navigateur (window.Adressage) et sous Node (module.exports) pour les tests.
   ========================================================= */
(function (root) {
  "use strict";

  const RAYON_RUE_M = 100;     // rue connue la plus proche à moins de 100 m (accès par une ruelle non cartographiée) ; au-delà -> adresse Sédix
  const RAYON_ZONE_KM = 6;     // au-delà, pas de zone postale connue
  const RAYON_COMMUNE_KM = 80; // hors Estuaire : commune la plus proche à moins de 80 km, sinon pas de code postal
  const GABON = [-4.0, 8.6, 2.35, 14.55];   // rectangle autour du Gabon (sud, ouest, nord, est)

  // Les 9 provinces, dans l'ordre des codes ISO 3166-2:GA (GA-1 à GA-9) = 1er chiffre du code postal.
  const PROVINCES = [
    { chiffre: 1, nom: "Estuaire", chefLieu: "Libreville" },
    { chiffre: 2, nom: "Haut-Ogooué", chefLieu: "Franceville" },
    { chiffre: 3, nom: "Moyen-Ogooué", chefLieu: "Lambaréné" },
    { chiffre: 4, nom: "Ngounié", chefLieu: "Mouila" },
    { chiffre: 5, nom: "Nyanga", chefLieu: "Tchibanga" },
    { chiffre: 6, nom: "Ogooué-Ivindo", chefLieu: "Makokou" },
    { chiffre: 7, nom: "Ogooué-Lolo", chefLieu: "Koulamoutou" },
    { chiffre: 8, nom: "Ogooué-Maritime", chefLieu: "Port-Gentil" },
    { chiffre: 9, nom: "Woleu-Ntem", chefLieu: "Oyem" }
  ];

  let D = null;                // données chargées (Estuaire)
  let N = [];                  // communes des 9 provinces (code postal par commune)
  let enChargement = null;

  /* ---------- Géométrie (projection locale en mètres, précise à l'échelle d'une ville) ---------- */
  const R = 6371008.8, rad = x => x * Math.PI / 180;
  function proj(lat0) { const k = Math.cos(rad(lat0)); return (lat, lng) => [rad(lng) * R * k, rad(lat) * R]; }
  function kmEntre(a, b) {
    const dLa = rad(b[0] - a[0]), dLo = rad(b[1] - a[1]);
    const h = Math.sin(dLa / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h)) / 1000;
  }
  // Projection d'un point sur une polyligne : distance au tracé, abscisse depuis le début, côté.
  function surRue(pts, lat, lng) {
    const P = proj(lat), [px, py] = P(lat, lng);
    let best = null, cumul = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = P(pts[i][0], pts[i][1]), [bx, by] = P(pts[i + 1][0], pts[i + 1][1]);
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, L = Math.sqrt(L2);
      if (L === 0) continue;
      let t = ((px - ax) * dx + (py - ay) * dy) / L2; t = Math.max(0, Math.min(1, t));
      const qx = ax + t * dx, qy = ay + t * dy, d = Math.hypot(px - qx, py - qy);
      if (!best || d < best.dist) {
        const cross = dx * (py - ay) - dy * (px - ax);   // > 0 : à gauche du sens de la rue
        best = { dist: d, abscisse: cumul + t * L, gauche: cross > 0 };
      }
      cumul += L;
    }
    return best;
  }
  function dansPolygone(rings, lat, lng) {           // rings : [[ [lng,lat], ... ], trous...]
    let dedans = false;
    rings.forEach((ring, k) => {
      let inR = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > lat) !== (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) inR = !inR;
      }
      if (inR) dedans = k === 0 ? true : false;
    });
    return dedans;
  }

  /* ---------- Numérotation métrique ---------- */
  function numeroMetrique(abscisse, gauche) {
    let n = Math.max(1, Math.round(abscisse));
    const impair = n % 2 === 1;
    if (gauche !== impair) n += 1;                    // gauche = impair, droite = pair
    return n;
  }

  /* ---------- Chargement ---------- */
  const lireJson = url => fetch(url, { cache: "no-cache" }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  async function charger(url = "donnees/estuaire.json", urlCommunes = url.replace(/[^/]*$/, "communes_gabon.json")) {
    if (D) return D;
    if (!enChargement) enChargement = Promise.all([
      lireJson(url).catch(() => ({ communes: [], zones: [], rues: [] })),
      lireJson(urlCommunes).then(j => j.communes || []).catch(() => [])
    ]).then(([j, nat]) => { N = nat; return (D = indexer(j)); });
    return enChargement;
  }
  const CASE = 0.005, MARGE = 0.0011;   // case de grille ~550 m ; marge ~120 m (rayon de rue 100 m)
  // Noms écrits en capitales dans OSM (« Rue John Fitzgerald KENNEDY ») : majuscule initiale seulement.
  // Les chiffres romains (II, XVI…) restent en capitales.
  const PETITS_MOTS = new Set(["de", "du", "des", "la", "le", "les", "et", "en", "sur", "aux", "au"]);
  function joliNom(s) {
    const t = String(s || "").replace(/[A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ'’]+/g, w => /^[IVXLC]+$/.test(w) ? w : w[0] + w.slice(1).toLowerCase());
    return t.split(" ").map((m, i) => i && PETITS_MOTS.has(m.toLowerCase()) && /^[A-ZÀ-Þ][a-zà-ÿ]*$/.test(m) ? m.toLowerCase() : m).join(" ");
  }
  function indexer(j) {
    j.communes = j.communes || []; j.zones = j.zones || []; j.rues = j.rues || [];
    j.rues.forEach(r => { if (r.nom) r.nom = joliNom(r.nom); });
    j.communeParCode = Object.fromEntries(j.communes.map(c => [c.code, c]));
    // Contours imbriqués (ex. Akanda dans le contour OSM de Libreville) : le contour prioritaire gagne.
    j.communesParTaille = [...j.communes].sort((x, y) => (y.priorite || 0) - (x.priorite || 0));
    j.rues.forEach(r => { r.bbox = r.pts.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [90, 180, -90, -180]); });
    // Grille de cases d'environ 550 m : chaque rue est rangée dans les cases que touche sa boîte (élargie de la marge de recherche).
    j.grille = new Map();
    j.rues.forEach(r => {
      for (let a = Math.floor((r.bbox[0] - MARGE) / CASE); a <= Math.floor((r.bbox[2] + MARGE) / CASE); a++)
        for (let b = Math.floor((r.bbox[1] - MARGE) / CASE); b <= Math.floor((r.bbox[3] + MARGE) / CASE); b++) {
          const k = a + ":" + b; if (!j.grille.has(k)) j.grille.set(k, []); j.grille.get(k).push(r);
        }
    });
    return j;
  }
  function utiliser(json, communesGabon) { D = indexer(json); if (communesGabon) N = communesGabon.communes || communesGabon; return D; }   // pour les tests
  function communeNationale(lat, lng) {
    if (!N.length || lat < GABON[0] || lat > GABON[2] || lng < GABON[1] || lng > GABON[3]) return null;
    let best = null, bd = Infinity;
    N.forEach(c => { const d = kmEntre([lat, lng], [c.lat, c.lng]); if (d < bd) { bd = d; best = c; } });
    return bd <= RAYON_COMMUNE_KM ? best : null;
  }

  /* ---------- Recherche de la commune et de la zone ---------- */
  function communeDe(lat, lng) {
    const c = D.communesParTaille.find(c => c.contour && c.contour.some(poly => dansPolygone(poly, lat, lng)));   // contour = [polygone = [anneau, trous…], …]
    return c || null;
  }
  function zoneDe(lat, lng, commune) {
    let cand = D.zones.filter(z => !commune || z.commune === commune.code);
    if (!cand.length) cand = D.zones;
    let best = null, bd = Infinity;
    cand.forEach(z => { const d = kmEntre([lat, lng], [z.lat, z.lng]); if (d < bd) { bd = d; best = z; } });
    return bd <= RAYON_ZONE_KM ? best : null;
  }
  function rueDe(lat, lng) {
    const m = MARGE;
    let best = null;
    for (const r of D.grille.get(Math.floor(lat / CASE) + ":" + Math.floor(lng / CASE)) || []) {
      if (lat < r.bbox[0] - m || lat > r.bbox[2] + m || lng < r.bbox[1] - m || lng > r.bbox[3] + m) continue;
      const s = surRue(r.pts, lat, lng);
      if (s && s.dist <= RAYON_RUE_M && (!best || s.dist < best.s.dist)) best = { r, s };
    }
    return best;
  }

  /* ---------- Calcul d'une adresse ---------- */
  // sedix : { zone, secteur, num } calculé par l'app à partir du Plus Code (adresse de secours).
  // Code postal = un par commune (11000 Libreville, 12000 Akanda, 13000 Cocobeach, 14000 Kango, 15000 Ntoum, 16000 Owendo).
  // Données anciennes sans « cp » : table de secours.
  const CP_SECOURS = { "11": "11000", "12": "16000", "13": "12000", "14": "15000", "15": "14000", "16": "13000" };
  const cpDe = c => c ? (c.cp || CP_SECOURS[c.code] || "") : "";
  function calculer(lat, lng, sedix) {
    if (!D) throw new Error("Adressage.charger() d'abord");
    let commune = communeDe(lat, lng);
    const zone = zoneDe(lat, lng, commune);
    if (!commune && zone) commune = D.communeParCode[zone.commune] || null;
    const trouve = rueDe(lat, lng);
    const a = {
      methode: trouve ? "metrique" : "sedix",
      numero: null, rue: null, rueId: null, rueProvisoire: false, distanceRue: null,
      quartier: zone ? zone.nom : "", quartierId: zone ? zone.code : "", codePostal: cpDe(commune),
      commune: commune ? commune.nom : "", communeCode: commune ? commune.code : "",
      sedix: sedix ? `${sedix.zone}·${sedix.secteur}·${sedix.num}` : "",
      lat: +lat.toFixed(6), lng: +lng.toFixed(6), couverture: commune || zone ? "rues" : ""
    };
    if (!commune && !zone && !trouve) {          // hors Estuaire : code postal de la commune la plus proche
      const c = communeNationale(lat, lng);
      if (c) { a.codePostal = c.cp; a.commune = c.nom; a.province = c.province; a.couverture = "commune"; }
    }
    if (trouve) {
      a.numero = numeroMetrique(trouve.s.abscisse, trouve.s.gauche);
      a.rue = trouve.r.nom; a.rueId = trouve.r.id; a.rueProvisoire = !!trouve.r.provisoire;
      a.distanceRue = Math.round(trouve.s.dist);
      if (trouve.r.pp) a.nomPropose = trouve.r.pp;            // nom proposé par Sédix (jamais officiel)
      // « Voie 12 » est numérotée dans son quartier : si l'adresse tombe dans un autre quartier, on le précise.
      if (/^Voie \d+$/.test(a.rue) && trouve.r.q && trouve.r.q !== a.quartierId) {
        const zq = D.zones.find(z => z.code === trouve.r.q);
        if (zq) a.rue = `${a.rue} (${zq.nom})`;
      }
    }
    return a;
  }

  /* ---------- Écriture (norme S42) ---------- */
  const sansAccents = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  function lignes(a, { destinataire = "", international = false } = {}) {
    const up = s => (international ? sansAccents(s) : s).toUpperCase();
    const l2 = a.methode === "metrique" ? `${a.numero}${a.suffixe ? " " + a.suffixe : ""} ${a.rue}` : `SÉDIX ${a.sedix}`;
    const out = [];
    if (destinataire) out.push(international ? sansAccents(destinataire) : destinataire);
    out.push(up(l2));
    if (a.quartier) out.push(up(a.quartier));
    out.push(up([a.codePostal, a.commune].filter(Boolean).join(" ")));
    if (international) out.push("GABON");
    return out.filter(Boolean);
  }
  const uneLigne = a => [a.methode === "metrique" ? `${a.numero}${a.suffixe ? " " + a.suffixe : ""} ${a.rue}` : `Sédix ${a.sedix}`, a.quartier, [a.codePostal, a.commune].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  /* ---------- Zones : recherche par nom ou par code ---------- */
  function zones() { return D ? D.zones : []; }
  function zoneParCode(id) { return D ? D.zones.find(z => z.code === id) || null : null; }   // identifiant interne de quartier
  function communesGabon() { return N.map(c => ({ cp: c.cp, nom: c.nom, province: c.province, provinceNom: c.provinceNom, lat: c.lat, lng: c.lng })); }
  function communes() { return D ? D.communes.map(c => ({ code: c.code, cp: cpDe(c), nom: c.nom, lat: c.centre[0], lng: c.centre[1] })) : []; }
  function communeParCodePostal(cp) { return communes().find(c => c.cp === cp) || communesGabon().find(c => c.cp === cp) || null; }

  const api = { PROVINCES, charger, utiliser, calculer, lignes, uneLigne, zones, zoneParCode, communes, communesGabon, communeParCodePostal, joliNom, numeroMetrique, surRue, kmEntre,
    pret: () => !!D, info: () => D ? { version: D.version, genere: D.genere, zones: D.zones.length, rues: D.rues.length, communes: D.communes.length, sources: D.sources || [] } : null };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Adressage = api;
})(typeof window !== "undefined" ? window : globalThis);
