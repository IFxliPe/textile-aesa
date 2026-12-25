/* Textile & AESA – application du tableau de bord « Consommation textile et AESA ».
   1. Le sas ouvre le contenu : version chiffrée (PBKDF2 + AES-GCM avec Web Crypto, rien n'est envoyé)
      ou version « app » (compte Supabase, le contenu n'est envoyé qu'aux personnes invitées).
   2. Une page par thème, choisie par l'ancre de l'adresse (#achats, #profils…).
   3. Graphiques dessinés à la main : SVG pour les courbes, barres HTML animées par transform.
   Ce fichier ne contient aucun résultat : les chiffres arrivent dans le paquet chiffré. */
'use strict';

// Le site ne doit pas être affiché dans un cadre d'un autre site (protection contre le « clickjacking »).
if (window.top !== window.self) {
  document.documentElement.hidden = true;
  try { window.top.location = window.self.location.href; } catch (e) { /* navigation bloquée : la page reste masquée */ }
}

(() => {
  const $ = (sel, racine = document) => racine.querySelector(sel);
  const $$ = (sel, racine = document) => [...racine.querySelectorAll(sel)];
  const NS = 'http://www.w3.org/2000/svg';
  const CLE_SESSION = 'textile-aesa-cle';
  let clientSupabase = null;  // version « app » seulement
  const COMPTE_GENERAL = 'acces@textile-aesa.app';  // compte partagé de l'accès général (sans boîte mail)
  const CLE_STOCKAGE = 'textile-aesa-session';      // session Supabase gardée sur cet appareil
  const racine = document.documentElement;

  try {
    const theme = localStorage.getItem('theme');
    if (theme === 'light' || theme === 'dark') racine.dataset.theme = theme;
  } catch (e) { /* stockage indisponible : thème du système */ }

  /* ------------------------------------------------------------ formats */
  const formats = {};
  const ESP = ' ';
  function nb(v, dec = 1, fixe = false) {
    const cle = dec + (fixe ? 'f' : '');
    const f = formats[cle] || (formats[cle] = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: dec, minimumFractionDigits: fixe ? dec : 0 }));
    return f.format(v);
  }
  const pct = (v, dec = 1) => nb(v, dec) + ESP + '%';
  const euros = v => nb(v, 0) + ESP + '€';
  const signe = (v, dec = 1) => {
    const texte = nb(Math.abs(v), dec);
    return (texte === '0' ? '' : v > 0 ? '+' : '−') + texte;
  };
  const borne = (v, min, max) => Math.min(max, Math.max(min, v));

  /* ------------------------------------------------- création d'éléments */
  function h(tag, props = {}, ...enfants) {
    const el = document.createElement(tag);
    for (const [cle, val] of Object.entries(props)) {
      if (val == null || val === false) continue;
      if (cle === 'classe') el.className = val;
      else if (cle === 'texte') el.textContent = val;
      else if (cle === 'vars') for (const [nom, v] of Object.entries(val)) el.style.setProperty(nom, v);
      else if (cle.startsWith('on')) el.addEventListener(cle.slice(2), val);
      else el.setAttribute(cle, val === true ? '' : val);
    }
    for (const e of enfants.flat()) if (e != null && e !== false) el.append(e);
    return el;
  }
  function s(tag, attrs = {}, parent) {
    const el = document.createElementNS(NS, tag);
    for (const [cle, val] of Object.entries(attrs)) {
      if (val == null) continue;
      if (cle === 'classe') el.setAttribute('class', val);
      else if (cle === 'texte') el.textContent = val;
      else if (cle === 'remplir') el.style.fill = val;
      else el.setAttribute(cle, val);
    }
    if (parent) parent.appendChild(el);
    return el;
  }
  const svgRacine = (l, ht, etiquette) => s('svg', { viewBox: `0 0 ${l} ${ht}`, width: l, height: ht, role: 'img', 'aria-label': etiquette });
  function ico(nom, classe = 'ico') {
    const el = s('svg', { classe, 'aria-hidden': 'true', focusable: 'false' });
    s('use', { href: '#i-' + nom }, el);
    return el;
  }

  // Générateur pseudo-aléatoire à graine : la penderie a toujours la même allure.
  function alea(graine) {
    let a = graine >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const requeteMouvement = matchMedia('(prefers-reduced-motion: reduce)');
  const mouvementReduit = () => requeteMouvement.matches;
  const apres = (ms, f) => setTimeout(f, mouvementReduit() ? 0 : ms);
  const prochaineImage = f => requestAnimationFrame(() => requestAnimationFrame(f));
  // Transition de vue du navigateur. Si une autre la remplace (clics rapides), ses promesses sont rejetées :
  // on l'accepte sans erreur dans la console, et « apres » s'exécute dans tous les cas.
  function transitionVue(maj, apres = () => {}) {
    const t = document.startViewTransition(maj);
    t.ready.catch(() => {});
    t.finished.then(apres, apres);
    return t;
  }

  /* ------------------------------------------------------------ infobulle */
  const bulle = $('#infobulle');
  let minuterieBulle;
  function afficherBulle(x, y, titre, texte) {
    bulle.replaceChildren(h('b', { texte: titre }), texte || '');
    bulle.classList.add('visible');
    const r = bulle.getBoundingClientRect();
    let gauche = x + 14, haut = y + 16;
    if (gauche + r.width > innerWidth - 8) gauche = x - r.width - 14;
    if (haut + r.height > innerHeight - 8) haut = y - r.height - 12;
    bulle.style.left = Math.max(8, gauche) + 'px';
    bulle.style.top = Math.max(8, haut) + 'px';
  }
  const masquerBulle = () => bulle.classList.remove('visible');
  function infobulle(el, contenu) {
    el.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') afficherBulle(e.clientX, e.clientY, ...contenu()); });
    el.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') masquerBulle(); });
    el.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse') return;
      afficherBulle(e.clientX, e.clientY, ...contenu());
      clearTimeout(minuterieBulle);
      minuterieBulle = setTimeout(masquerBulle, 2600);
    });
    el.addEventListener('focus', () => {
      const r = el.getBoundingClientRect();
      afficherBulle(r.left + r.width / 2, r.bottom, ...contenu());
    });
    el.addEventListener('blur', masquerBulle);
  }
  addEventListener('scroll', masquerBulle, { passive: true });

  /* ---------------------------------------------------- commandes communes */
  function segments(conteneur, options, valeur, auChoix) {
    const boutons = options.map(([val, libelle]) => {
      const b = h('button', {
        type: 'button', 'aria-pressed': String(val === valeur), texte: libelle,
        onclick: () => {
          if (b.getAttribute('aria-pressed') === 'true') return;
          boutons.forEach(x => x.setAttribute('aria-pressed', String(x === b)));
          auChoix(val);
        },
      });
      return b;
    });
    conteneur.replaceChildren(...boutons);
    if (!conteneur.dataset.loupe) { conteneur.dataset.loupe = '1'; loupe(conteneur, { portee: 110, gain: .16 }); }
    return { choisir(val) { boutons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === val))); } };
  }

  function remplissageCurseur(curseur) {
    const p = (curseur.value - curseur.min) / (curseur.max - curseur.min) * 100;
    curseur.style.setProperty('--pct', p + '%');
  }

  // Redessine un graphique quand la largeur de son conteneur change (y compris quand sa page s'affiche).
  const dessins = new Map();
  const observateur = new ResizeObserver(entrees => {
    for (const entree of entrees) {
      const d = dessins.get(entree.target);
      const largeur = Math.round(entree.contentRect.width);
      if (!d || !largeur || largeur === d.largeur) continue;
      d.largeur = largeur;
      cancelAnimationFrame(d.image);
      d.image = requestAnimationFrame(() => d.dessiner(largeur));
    }
  });
  function suivreLargeur(el, dessiner) {
    const d = { dessiner, largeur: 0, image: 0 };
    dessins.set(el, d);
    observateur.observe(el);
    // Le premier dessin note sa largeur : l'observateur ne redessine pas aussitôt (ce qui couperait une animation).
    return () => {
      const largeur = Math.round(el.clientWidth);
      if (largeur) { d.largeur = largeur; dessiner(largeur); }
      return largeur > 0;
    };
  }

  function tableau(details, entetes, lignes) {
    const numerique = entetes.map((_, j) => lignes.every(l => typeof l[j] === 'number'));
    const table = h('table', {},
      h('thead', {}, h('tr', {}, entetes.map((e, j) => h('th', { classe: numerique[j] ? 'n' : null, scope: 'col', texte: e })))),
      h('tbody', {}, lignes.map(l => h('tr', {}, l.map((v, j) => h('td', { classe: numerique[j] ? 'n' : null, texte: typeof v === 'number' ? nb(v, 2) : v }))))));
    details.append(h('div', { classe: 'tableau-defile' }, table));
  }

  /* -------------------------------------------------- compteurs animés */
  // Un nombre écrit en français (« 3,5 », « 10 % », « 1 000 ») monte de 0 à sa valeur.
  function compter(el, duree = 1000) {
    const original = el.dataset.texte || (el.dataset.texte = el.textContent);
    const m = original.match(/^(\D*?)([\d   ]+(?:,\d+)?)(.*)$/s);
    if (!m || mouvementReduit()) { el.textContent = original; return; }
    const cible = parseFloat(m[2].replace(/[\s  ]/g, '').replace(',', '.'));
    const dec = (m[2].split(',')[1] || '').length;
    const jeton = (el._jeton = (el._jeton || 0) + 1);
    const debut = performance.now();
    const pas = t => {
      if (el._jeton !== jeton) return;
      const x = Math.min(1, (t - debut) / duree);
      const e = x === 1 ? 1 : 1 - Math.pow(2, -10 * x);
      el.textContent = x === 1 ? original : m[1] + nb(cible * e, dec, true) + m[3];
      if (x < 1) requestAnimationFrame(pas);
    };
    requestAnimationFrame(pas);
  }

  /* ---------------------------------------------------- bulles « Comment lire » et lexique */
  function bullesInfo() {
    const fenetre = $('#bulle-info');
    let ouvert = null;
    const fermer = () => {
      if (!ouvert) return;
      ouvert.setAttribute('aria-expanded', 'false');
      ouvert = null;
      fenetre.hidden = true;
    };
    const ouvrir = bouton => {
      fermer();
      ouvert = bouton;
      bouton.setAttribute('aria-expanded', 'true');
      const [titre, corps] = bouton.dataset.terme ? LEXIQUE[bouton.dataset.terme] : ['Comment lire', bouton.dataset.info];
      fenetre.replaceChildren(h('b', { texte: titre }), corps);
      fenetre.hidden = false;
      const r = bouton.getBoundingClientRect(), f = fenetre.getBoundingClientRect();
      fenetre.style.left = borne(bouton.dataset.terme ? r.left : r.right - f.width, 8, innerWidth - f.width - 8) + 'px';
      fenetre.style.top = (r.bottom + 8 + f.height > innerHeight ? r.top - f.height - 8 : r.bottom + 8) + 'px';
    };
    document.addEventListener('click', e => {
      const bouton = e.target.closest('.bouton-info, .terme');
      if (bouton) { e.preventDefault(); return ouvert === bouton ? fermer() : ouvrir(bouton); }
      if (ouvert && !fenetre.contains(e.target)) fermer();
    });
    document.addEventListener('keydown', e => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('terme')) { e.preventDefault(); e.target.click(); }
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') { const b = ouvert; fermer(); if (b) b.focus(); } });
    addEventListener('scroll', fermer, { passive: true });
    return fermer;
  }

  /* ------------------------------------------------------------- penderie */
  // De vrais vêtements sur des tringles : un vêtement dessiné = une pièce. Chaque dessin tient dans une boîte
  // de 100 × 130, crochet en (50, 0) : [contour, coutures]. Mêmes dessins que la présentation de la tâche 3.
  const VETEMENTS = {
    tshirt: ['M32 24 L8 38 L17 60 L28 54 V112 H72 V54 L83 60 L92 38 L68 24 Q50 38 32 24Z', 'M12 47 L22 41 M88 47 L78 41 M28 106 H72'],
    debardeur: ['M34 22 V38 Q33 50 26 56 V112 H74 V56 Q67 50 66 38 V22 H57 V32 Q50 44 43 32 V22Z', 'M26 106 H74'],
    chemise: ['M35 22 L14 32 L5 96 L20 99 L28 62 V114 H72 V62 L80 99 L95 96 L86 32 L65 22 L50 34Z', 'M50 34 V114 M35 22 L43 41 L50 34 L57 41 L65 22 M6 89 L21 92 M94 89 L79 92'],
    pantalon: ['M28 24 H72 L78 126 H56 L50 62 L44 126 H22Z', 'M27 32 H73 M50 32 V60'],
    robe: ['M35 22 V44 L38 62 L16 126 H84 L62 62 L65 44 V22 L57 22 Q50 36 43 22Z', 'M38 62 H62 M44 66 L36 122 M56 66 L64 122'],
    jupe: ['M32 24 H68 L86 100 H14Z', 'M31 32 H69 M44 36 L36 97 M56 36 L64 97'],
    pull: ['M34 22 L14 34 L4 98 L20 102 L28 62 V112 H72 V62 L80 102 L96 98 L86 34 L66 22 Q50 32 34 22Z', 'M28 103 H72 M6 90 L22 94 M94 90 L78 94'],
    manteau: ['M34 20 L14 34 L8 92 L22 94 L26 62 V126 H49 V44Z M66 20 L86 34 L92 92 L78 94 L74 62 V126 H51 V44Z', 'M31 84 H42 M58 84 H69'],
    chaussures: ['M8 100 V56 Q20 64 30 55 L52 76 Q60 84 76 86 Q93 89 93 102 V112 H8Z', 'M8 102 H93 M38 63 L31 71 M46 71 L39 79'],
  };
  const CINTRE = 'M50 -2 V12 M24 27 L50 12 L76 27';
  // Ordre de tirage sur les tringles (formes illustratives ; les chaussures ne se suspendent pas).
  const SUSPENDUS = ['tshirt', 'tshirt', 'pantalon', 'debardeur', 'pull', 'chemise', 'tshirt', 'manteau', 'robe', 'pantalon', 'jupe', 'pull'];

  // Petit dessin de vêtement, pour les listes par catégorie.
  function dessinVetement(forme) {
    const svg = s('svg', { classe: 'dessin-vetement', viewBox: '0 -4 100 134', 'aria-hidden': 'true', focusable: 'false' });
    if (forme !== 'chaussures') s('path', { classe: 'crochet', d: CINTRE }, svg);
    s('path', { classe: 'corps', d: VETEMENTS[forme][0] }, svg);
    s('path', { classe: 'couture', d: VETEMENTS[forme][1] }, svg);
    return svg;
  }

  function creerPenderie(conteneur, { capacite, hauteur = 150, graine = 7 }) {
    const hasard = alea(graine);
    const formes = Array.from({ length: capacite }, () => ({
      forme: SUSPENDUS[Math.floor(hasard() * SUSPENDUS.length)], teinte: Math.floor(hasard() * 4), taille: 0.92 + hasard() * 0.08,
    }));
    let etat = { portees: 0, dormantes: 0, colorier: null };
    let pieces = [], tringles = [];
    // Rangement : nombre de tringles, pièces par tringle, écart entre deux crochets, hauteur d'une tringle.
    let R = { parRang: capacite, pas: 0, hr: hauteur, lv: 0, largeur: 0 };
    // Pour le balancement : la partie qui pivote, le tissu, le centre de chaque pièce, son statut, son angle et sa vitesse.
    let balanciers = [], tissus = [], centres = [], statuts = [], angles = [], vitesses = [];

    // Assez de tringles pour que chaque vêtement montre au moins 42 % de sa largeur, sans descendre sous 40 px de haut.
    function ranger(largeur) {
      let plan = null;
      for (let rangs = 1; rangs <= 8; rangs++) {
        const hr = Math.max(40, hauteur / rangs), lv = (hr - 5) / 1.34;
        const parRang = Math.ceil(capacite / rangs), pas = (largeur - lv) / Math.max(1, parRang - 1);
        plan = { rangs, parRang, pas: Math.min(pas, lv * 1.15), hr, lv, largeur };
        if (pas / lv >= 0.42) break;
      }
      return plan;
    }

    function construire(largeur) {
      R = ranger(largeur);
      const H = Math.ceil(R.hr * R.rangs);
      const svg = s('svg', { viewBox: `0 0 ${largeur} ${H}`, width: largeur, height: H, 'aria-hidden': 'true', focusable: 'false' });
      const echelle = R.lv / 100;
      tringles = Array.from({ length: R.rangs }, (_, k) => s('line', { classe: 'tringle', x1: 1, x2: largeur - 1, y1: k * R.hr + 3, y2: k * R.hr + 3 }, svg));
      pieces = formes.map((f, i) => {
        const rang = Math.floor(i / R.parRang), cx = R.lv / 2 + R.pas * (i % R.parRang), haut = rang * R.hr + 3;
        const g = s('g', { classe: 'piece absente' }, svg);
        balanciers[i] = s('g', { classe: 'balancier' }, g);
        const dessin = s('g', { transform: `translate(${(cx - R.lv / 2).toFixed(2)} ${haut}) scale(${echelle.toFixed(4)})` }, balanciers[i]);
        s('path', { classe: 'crochet', d: CINTRE }, dessin);
        tissus[i] = s('path', { classe: 'corps t' + f.teinte, d: VETEMENTS[f.forme][0] }, dessin);
        s('path', { classe: 'couture', d: VETEMENTS[f.forme][1] }, dessin);
        centres[i] = cx;
        return g;
      });
      angles = new Float64Array(capacite);
      vitesses = new Float64Array(capacite);
      conteneur.replaceChildren(svg);
      appliquer(false);
    }

    function appliquer(animer, sens = 1) {
      const total = Math.round(etat.portees + etat.dormantes), np = Math.round(etat.portees);
      const pasRetard = animer ? Math.min(14, 650 / Math.max(total, 1)) : 0;
      tringles.forEach((ligne, k) => ligne.classList.toggle('vide', k > 0 && k * R.parRang >= total));   // une tringle sans vêtement ne se montre pas
      pieces.forEach((g, i) => {
        const statut = i < np ? 'portee' : i < total ? 'dort' : 'absente';
        g.style.setProperty('--retard', Math.max(0, sens > 0 ? i : total - i) * pasRetard + 'ms');
        g.setAttribute('class', 'piece ' + statut);
        statuts[i] = statut;
        tissus[i].style.fill = (statut !== 'absente' && etat.colorier && etat.colorier(i, statut)) || '';
      });
    }

    // Balancement : la main (souris ou doigt) qui traverse la penderie pousse les vêtements. Chacun oscille
    // autour de son crochet comme un pendule amorti, entraîne un peu ses voisins de tringle, puis s'immobilise.
    const RAIDEUR = 34, AMORTI = 3.6, COUPLAGE = 9, ANGLE_MAX = 14;
    let imageBalance = 0, tBalance = 0, precedent = null;
    function balancer(t) {
      const dt = Math.min((t - tBalance) / 1000, 1 / 30), n = pieces.length;
      tBalance = t;
      let encore = false;
      for (let i = 0; i < n; i++) {
        const colonne = i % R.parRang;
        const gauche = colonne > 0 ? angles[i - 1] : angles[i];
        const droite = colonne < R.parRang - 1 && i < n - 1 ? angles[i + 1] : angles[i];
        vitesses[i] += (-RAIDEUR * angles[i] - AMORTI * vitesses[i] + COUPLAGE * (gauche + droite - 2 * angles[i])) * dt;
      }
      for (let i = 0; i < n; i++) {
        const avant = angles[i];
        angles[i] = borne(angles[i] + vitesses[i] * dt, -ANGLE_MAX, ANGLE_MAX);
        if (Math.abs(angles[i]) < .04 && Math.abs(vitesses[i]) < .3) { angles[i] = 0; vitesses[i] = 0; } else encore = true;
        if (angles[i] !== avant) balanciers[i].style.transform = angles[i] ? `rotate(${angles[i].toFixed(2)}deg)` : '';
      }
      imageBalance = encore ? requestAnimationFrame(balancer) : 0;
    }
    conteneur.addEventListener('pointermove', e => {
      if (mouvementReduit() || !pieces.length) return;
      const r = conteneur.getBoundingClientRect(), z = R.largeur / r.width || 1;   // z ≠ 1 en mode présentation (agrandi)
      const x = (e.clientX - r.left) * z, y = (e.clientY - r.top) * z;
      if (precedent && e.timeStamp - precedent.t < 120) {
        const vx = (x - precedent.x) / (Math.max(8, e.timeStamp - precedent.t) / 1000);   // px par seconde
        const de = Math.min(x, precedent.x), a = Math.max(x, precedent.x), portee = R.lv / 2;
        const debut = Math.floor(y / R.hr) * R.parRang;
        for (let i = Math.max(0, debut); i < Math.min(pieces.length, debut + R.parRang); i++) {
          if (statuts[i] === 'absente') continue;
          const effleure = Math.max(0, 1 - Math.max(0, de - centres[i], centres[i] - a) / portee);   // 1 si la main est passée dessus
          // Vers la droite, le bas du vêtement part à droite : rotation négative (sens antihoraire à l'écran).
          vitesses[i] = borne(vitesses[i] - vx * 0.03 * effleure, -120, 120);
        }
        if (!imageBalance) { tBalance = performance.now(); imageBalance = requestAnimationFrame(balancer); }
      }
      precedent = { x, t: e.timeStamp };
    });
    conteneur.addEventListener('pointerleave', () => { precedent = null; });

    const depart = suivreLargeur(conteneur, construire);
    depart();
    return {
      maj(nouvel, { animer = false, sens = 1 } = {}) {
        etat = { ...etat, ...nouvel };
        // Penderie d'une page encore jamais affichée : on la construit maintenant, vide, puis on l'anime.
        if (!pieces.length && depart()) void conteneur.offsetWidth;
        appliquer(animer && !mouvementReduit(), sens);
      },
    };
  }
  const legendePenderie = (el, entrees) => el.replaceChildren(...entrees.map(([couleur, texte]) =>
    h('span', {}, h('i', { classe: 'pastille', vars: { background: couleur } }), texte)));

  /* ------------------------------------------------------------- lexique */
  // Définitions courtes : elles s'ouvrent en touchant un mot souligné en pointillé et sont reprises dans Méthode.
  const LEXIQUE = {
    ponderation: ['Moyenne pondérée', 'Chaque réponse compte un peu plus ou un peu moins, pour que l’échantillon ressemble à la population française (âge, sexe, région, métier).'],
    mediane: ['Médiane', 'La valeur du milieu : la moitié des personnes est en dessous, l’autre moitié au-dessus. Les très gros acheteurs la font moins bouger que la moyenne.'],
    decile: ['Déciles P10 et P90', '10 % des personnes sont sous le P10 et 10 % au-dessus du P90. Entre les deux se trouvent huit personnes sur dix.'],
    ic95: ['Intervalle de confiance à 95 %', 'La marge d’incertitude due au fait que l’on interroge un échantillon et non toute la population. Si l’intervalle d’un écart croise 0, on ne peut pas dire que l’écart est net.'],
    poisson: ['Régression de Poisson', 'Un modèle fait pour les quantités que l’on compte (0, 1, 2 pièces…). Il mesure l’effet d’une caractéristique en gardant les autres égales. « ×1,20 » se lit : 20 % de plus que le groupe de référence.'],
    spearman: ['Corrélation de Spearman', 'Dit si deux grandeurs montent ensemble. +1 : toujours ensemble ; 0 : aucun lien ; −1 : l’une monte quand l’autre baisse. Un lien ne prouve pas une cause.'],
    cramer: ['V de Cramér', 'Mesure la force du lien entre deux réponses à choix, de 0 (aucun lien) à 1 (lien parfait). Il ne dit pas dans quel sens va le lien.'],
    eta2: ['Êta²', 'La part des écarts d’achats qui se trouve entre les groupes, de 0 (groupes identiques) à 1 (groupes totalement séparés). Il mesure une séparation, pas une explication.'],
    acm: ['ACM (analyse des correspondances multiples)', 'Résume beaucoup de réponses à choix en quelques axes : deux personnes qui répondent pareil se retrouvent proches.'],
    ward: ['Classification de Ward, puis k-means', 'Regroupe pas à pas les personnes proches, puis ajuste chaque groupe autour de son centre.'],
    stabilite: ['Stabilité (indice de Rand ajusté)', 'On refait le classement sur une partie des réponses et on regarde si les mêmes personnes restent ensemble. 1 : classement identique ; 0 : accord dû au hasard.'],
    effet_plan: ['Effet de plan', 'La précision perdue à cause de la pondération. Proche de 1, la perte est faible.'],
  };

  /* ======================================================== APPLICATION */
  // Couleur d'une icône posée sur la couleur pleine d'un profil : var(--p3) → var(--sur-p3) (blanc, ou foncé sur l'ocre).
  const surCouleur = couleur => couleur.replace('var(--p', 'var(--sur-p');
  // Éclat des grandes cartes de profil : la couleur pure, ou assombrie sur l'ocre (texte blanc lisible).
  const eclat = couleur => couleur.replace('var(--p', 'var(--eclat-p');
  const VUES = ['apercu', 'achats', 'garde-robe', 'facteurs', 'profils', 'impact', 'vous', 'methode'];
  const TITRES = { apercu: 'Aperçu', achats: 'Achats', 'garde-robe': 'Garde-robe', facteurs: 'Facteurs', profils: 'Profils', impact: 'Impact', vous: 'Et vous ?', methode: 'Méthode' };
  const premieresVisites = {};

  function demarrer(D) {
    // Une couleur par profil, dans l'ordre des profils (mêmes couleurs que la présentation de la tâche 3).
    const COULEURS = Object.fromEntries(D.profils.map((p, i) => [p.id, `var(--p${i + 1})`]));
    const P = Object.fromEntries(D.profils.map(p => [p.id, p]));
    const indicateur = cle => D.indicateurs.find(i => i.cle === cle);
    const flux = indicateur('Q25_RT');
    const pop = {
      flux: flux.moyenne, garde_robe: indicateur('STOCK_COMP').moyenne,
      portees: indicateur('TOT_PORT').moyenne,
    };
    const climat = D.aesa.categories.find(c => c.cle === 'climat').jours_limite;

    coquille();
    apercu(D, pop, flux, COULEURS);
    placard(pop);
    distribution(D, flux);
    concentration(D);
    intervalles(D, 'flux', $('#intervalles-flux'));
    intervalles(D, 'garde_robe', $('#intervalles-garde-robe'));
    groupes(D, pop, 'flux', $('#dimensions-achats'), $('#groupes-achats'));
    groupes(D, pop, 'garde_robe', $('#dimensions-garde-robe'), $('#groupes-garde-robe'));
    sexeAge(D, 'flux');
    sexeAge(D, 'stock');
    facteurs(D);
    sansSignales(D);
    spearman(D);
    cramer(D);
    profils(D, P, COULEURS);
    impact(D, pop, climat, COULEURS);
    simulateur(D, pop);
    etVous(D, COULEURS, pop, climat);
    methode(D);
    lentilles();
    reflets();
    presentation();
    routeur();
    goutteOnglets();
  }

  /* --------------------------------------------- navigation entre les pages */
  function routeur() {
    const fermerInfo = bullesInfo();
    const plus = $('#bouton-plus'), feuille = $('#feuille');
    const fermerFeuille = () => { feuille.hidden = true; plus.setAttribute('aria-expanded', 'false'); };
    plus.addEventListener('click', e => {
      e.stopPropagation();
      const ouvrir = feuille.hidden;
      feuille.hidden = !ouvrir;
      plus.setAttribute('aria-expanded', String(ouvrir));
    });
    document.addEventListener('click', e => { if (!feuille.hidden && !feuille.contains(e.target)) fermerFeuille(); });

    const cible = () => {
      const ancre = decodeURIComponent(location.hash.slice(1));
      if (VUES.includes(ancre)) return { vue: ancre };
      const el = ancre && document.getElementById(ancre);
      const section = el && el.closest('.vue');
      return section ? { vue: section.dataset.vue, el } : { vue: 'apercu' };
    };

    function afficher(enTransition = false) {
      const { vue, el } = cible();
      const section = document.querySelector(`.vue[data-vue="${vue}"]`);
      $$('.vue').forEach(v => { v.hidden = v !== section; });
      $$('[data-lien]').forEach(a => (a.dataset.lien === vue ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
      plus.classList.toggle('actif', !!feuille.querySelector(`[data-lien="${vue}"]`));
      fermerFeuille();
      fermerInfo();
      masquerBulle();
      document.title = `${TITRES[vue]} – Textile & AESA`;

      section.classList.remove('entree', 'retour');
      void section.offsetWidth;
      const premiere = !section.dataset.vue_vue;
      if (premiere) {
        section.dataset.vue_vue = '1';
        echelonner(section);
        section.classList.add('entree');
        $$('.compte', section).forEach((c, i) => compter(c, i ? 800 : 1100));
        (premieresVisites[vue] || []).forEach(f => f());
      } else if (!enTransition) {
        section.classList.add('retour');
      }
      document.dispatchEvent(new CustomEvent('vue-affichee', { detail: el }));
      if (racine.dataset.presentation != null) return;
      if (el) el.scrollIntoView({ behavior: mouvementReduit() ? 'auto' : 'smooth', block: 'start' });
      else window.scrollTo(0, 0);
    }

    // Changement de page : la nouvelle page glisse depuis le côté où l'on va (page suivante depuis la droite,
    // précédente depuis la gauche). Seule la zone centrale bouge ; la barre du haut reste fixe.
    let vueActuelle = null, jeton = 0;
    function naviguer() {
      const { vue } = cible();
      const avant = vueActuelle;
      vueActuelle = vue;
      if (!avant || avant === vue || !document.startViewTransition || mouvementReduit()) return afficher();
      const moi = ++jeton;
      racine.dataset.sens = VUES.indexOf(vue) > VUES.indexOf(avant) ? 'avant' : 'arriere';
      window.scrollTo(0, 0);   // l'ancienne page part d'en haut, comme la nouvelle : pas de saut vertical
      transitionVue(() => afficher(true), () => {
        if (moi === jeton) delete racine.dataset.sens;   // un clic rapide a pu lancer une autre transition
      });
    }
    addEventListener('hashchange', naviguer);
    naviguer();
  }

  // La carte principale mène et monte le plus ; les suivantes suivent avec des écarts qui raccourcissent.
  function echelonner(section) {
    let delai = 0;
    $$('.carte, .choix-profil', section).forEach((carte, i) => {
      if (i > 0) delai += Math.max(10, 46 - i * 5);
      carte.style.setProperty('--delai', Math.min(delai, 280) + 'ms');
      carte.style.setProperty('--distance', (i === 0 ? 14 : i < 4 ? 8 : 5) + 'px');
    });
  }
  const quandPremiereVisite = (vue, f) => (premieresVisites[vue] = premieresVisites[vue] || []).push(f);

  function coquille() {
    const boutonTheme = $('#bouton-theme');
    const themeActuel = () => racine.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const libelle = () => {
      const sombre = themeActuel() === 'dark';
      boutonTheme.setAttribute('aria-label', sombre ? 'Passer en thème clair' : 'Passer en thème sombre');
      boutonTheme.querySelector('use').setAttribute('href', sombre ? '#i-soleil' : '#i-lune');
    };
    libelle();
    boutonTheme.addEventListener('click', () => {
      const t = themeActuel() === 'dark' ? 'light' : 'dark';
      const appliquer = () => {
        racine.dataset.theme = t;
        try { localStorage.setItem('theme', t); } catch (e) { /* sans importance */ }
        libelle();
      };
      if (!document.startViewTransition || mouvementReduit()) return appliquer();
      // Le nouveau thème s'ouvre en cercle depuis le bouton.
      const r = boutonTheme.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const rayon = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      transitionVue(appliquer).ready.then(() => {
        racine.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${rayon}px at ${x}px ${y}px)`] },
          { duration: 560, easing: 'cubic-bezier(.2, .8, .2, 1)', pseudoElement: '::view-transition-new(root)' });
      }, () => { /* transition interrompue : le thème est quand même appliqué */ });
    });
    $('#bouton-verrou').addEventListener('click', () => {
      try { sessionStorage.removeItem(CLE_SESSION); } catch (e) { /* rien à effacer */ }
      const recharger = () => location.replace(location.pathname);
      // Version « app » : on ferme la session de cet appareil seulement.
      if (!clientSupabase) return recharger();
      // On efface d'abord la session de cet appareil : même hors ligne, le cadenas doit fermer l'accès.
      try { localStorage.removeItem(CLE_STOCKAGE); } catch (e) { /* stockage indisponible */ }
      Promise.race([clientSupabase.auth.signOut({ scope: 'local' }).catch(() => {}),
        new Promise(r => setTimeout(r, 1500))]).finally(recharger);
    });
    loupe($('.nav-pilule'), { portee: 130, gain: .22 });
  }

  /* ------------------------------------- effet loupe sur la barre de navigation */
  // Ressort amorti (réponse en secondes ; amorti 1 = sans rebond, moins de 1 = léger rebond) : il repart
  // toujours de sa position et de sa vitesse actuelles, donc le pointeur peut changer d'avis à tout moment
  // sans à-coup. « precision » : écart sous lequel on le considère arrivé (0,002 pour 0 → 1, 0,05 pour des pixels).
  function ressort(reponse = .22, amorti = 1, precision = .002) {
    const k = (2 * Math.PI / reponse) ** 2, c = 4 * Math.PI * amorti / reponse;
    return {
      x: 0, v: 0, cible: 0,
      pas(dt) {
        if (mouvementReduit()) { this.x = this.cible; this.v = 0; return false; }
        for (let i = 0; i < 4; i++) { this.v += (-k * (this.x - this.cible) - c * this.v) * dt / 4; this.x += this.v * dt / 4; }
        if (Math.abs(this.x - this.cible) < precision && Math.abs(this.v) < precision * 10) { this.x = this.cible; this.v = 0; return false; }
        return true;
      },
      saut(valeur) { this.x = this.cible = valeur; this.v = 0; },
    };
  }

  // Une boucle d'animation par composant, qui s'arrête d'elle-même quand tout est au repos.
  function boucle(etape) {
    let image = 0, dernier = 0;
    const tic = maintenant => {
      const dt = Math.min((maintenant - dernier) / 1000, 1 / 30);
      dernier = maintenant;
      image = etape(dt) ? requestAnimationFrame(tic) : 0;
    };
    return () => { if (!image) { dernier = performance.now(); image = requestAnimationFrame(tic); } };
  }

  // Comme le Dock du Mac : ce qui est près de la souris grossit.
  // Les mots grossis s'écartent, le point sous la souris reste sous la souris,
  // et le fond de la pilule s'allonge des deux côtés pour les contenir.
  function loupe(nav, { portee, gain }) {
    const liens = $$(':scope > a, :scope > button', nav);
    const forces = liens.map(() => ressort());
    let mesures = [], q = 0, actif = false, image = 0, dernier = 0;

    // Positions au repos (offsetLeft / offsetTop ignorent les transformations en cours).
    const mesurer = () => {
      mesures = liens.map(l => ({ debut: l.offsetLeft, taille: l.offsetWidth }));
    };

    function dessiner() {
      const t = forces.map(f => f.x);
      const ajouts = mesures.map((m, i) => m.taille * gain * t[i]);
      let k = mesures.findIndex(m => q < m.debut + m.taille);
      if (k < 0) k = mesures.length - 1;
      let ancrage = borne((q - mesures[k].debut) / mesures[k].taille, 0, 1) * ajouts[k];
      for (let i = 0; i < k; i++) ancrage += ajouts[i];
      let cumul = 0;
      liens.forEach((l, i) => {
        const dx = cumul + ajouts[i] / 2 - ancrage;
        cumul += ajouts[i];
        l.style.transform = t[i] > .001 || Math.abs(dx) > .05 ? `translate3d(${dx.toFixed(2)}px,0,0) scale(${(1 + gain * t[i]).toFixed(4)})` : '';
        l.classList.toggle('devant', t[i] > .4);
      });
      nav.style.setProperty('--g', ancrage.toFixed(2) + 'px');
      nav.style.setProperty('--d', (cumul - ancrage).toFixed(2) + 'px');
    }
    function tic(maintenant) {
      const dt = Math.min((maintenant - dernier) / 1000, 1 / 30);
      dernier = maintenant;
      let encore = false;
      forces.forEach(f => { encore = f.pas(dt) || encore; });
      dessiner();
      image = encore ? requestAnimationFrame(tic) : 0;
    }
    const lancer = () => { if (!image) { dernier = performance.now(); image = requestAnimationFrame(tic); } };

    nav.addEventListener('pointerenter', e => {
      // Pas au doigt, pas si l'utilisateur a demandé moins d'animations, pas quand la pilule défile (écran étroit)
      // ni quand ses boutons passent sur deux lignes.
      actif = e.pointerType !== 'touch' && !mouvementReduit() && racine.dataset.presentation == null &&
        getComputedStyle(nav).overflowX === 'visible' && liens.every(l => l.offsetTop === liens[0].offsetTop);
      if (actif) mesurer();
    });
    nav.addEventListener('pointermove', e => {
      if (!actif) return;
      const r = nav.getBoundingClientRect();
      q = e.clientX - r.left - nav.clientLeft;
      let proche = null, ecart = Infinity;
      mesures.forEach((m, i) => {
        const d = Math.abs(m.debut + m.taille / 2 - q);
        // Mots de largeurs différentes : on mesure depuis le bord du mot, pour qu'un mot long grossisse autant qu'un court.
        const u = Math.max(0, 1 - Math.max(0, d - m.taille * .35) / portee);
        forces[i].cible = u * u * (3 - 2 * u);
        if (d < ecart) { ecart = d; proche = liens[i]; }
      });
      liens.forEach(l => l.classList.toggle('proche', l === proche));
      lancer();
    });
    nav.addEventListener('pointerleave', () => {
      if (!actif) return;
      forces.forEach(f => { f.cible = 0; });
      liens.forEach(l => l.classList.remove('proche'));
      lancer();
    });
  }

  /* ---------------------------------------------- lentille sur les graphiques */
  // La même loupe, pour les graphiques et les commandes : chaque élément reçoit --t (0 loin du pointeur,
  // 1 juste dessous) et le conteneur --a (0 au repos, 1 survolé). Le CSS décide ce qui grossit et ne touche
  // jamais à ce qui porte une valeur : une barre s'épaissit ou s'élargit mais garde sa longueur, une bulle garde son aire.
  function lentille(conteneur, selecteur, { axe = 'y', portee = 46, porteur = el => el } = {}) {
    if (!conteneur) return;
    conteneur.classList.add('lentille');
    let elements = [], porteurs = [], centres = [], forces = [], ecrits = [], actif = false, ecritA = '';
    const activite = ressort(.25);
    // On n'écrit une valeur que si elle a changé : un élément au repos ne coûte rien au navigateur.
    const lancer = boucle(dt => {
      let encore = activite.pas(dt);
      const a = activite.x.toFixed(2);
      if (a !== ecritA) { conteneur.style.setProperty('--a', a); ecritA = a; }
      forces.forEach((f, i) => {
        if (f.pas(dt)) encore = true;
        const t = f.x.toFixed(3);
        if (t !== ecrits[i]) { porteurs[i].style.setProperty('--t', t); ecrits[i] = t; }
      });
      return encore;
    });
    // Centres relatifs au conteneur : ils ne changent pas quand la page défile.
    function mesurer() {
      const nouveaux = $$(selecteur, conteneur);
      if (nouveaux.length !== elements.length || nouveaux.some((el, i) => el !== elements[i])) {
        porteurs.forEach(p => p.style.removeProperty('--t'));
        elements = nouveaux;
        porteurs = elements.map(porteur);
        forces = elements.map(() => ressort(.2));
        ecrits = [];
      }
      const r0 = conteneur.getBoundingClientRect();
      centres = elements.map(el => {
        const r = el.getBoundingClientRect();
        return [r.left + r.width / 2 - r0.left, r.top + r.height / 2 - r0.top];
      });
    }
    conteneur.addEventListener('pointerenter', e => {
      actif = e.pointerType !== 'touch' && !mouvementReduit() && racine.dataset.presentation == null;
      if (!actif) return;
      mesurer();
      activite.cible = 1;
      lancer();
    });
    conteneur.addEventListener('pointermove', e => {
      if (!actif) return;
      if (!elements.length || !elements[0].isConnected) mesurer();   // graphique redessiné entre-temps
      const r0 = conteneur.getBoundingClientRect();
      const x = e.clientX - r0.left, y = e.clientY - r0.top;
      centres.forEach(([cx, cy], i) => {
        const d = axe === 'x' ? Math.abs(x - cx) : axe === 'y' ? Math.abs(y - cy) : Math.hypot(x - cx, y - cy);
        const u = Math.max(0, 1 - d / portee);
        forces[i].cible = u * u * (3 - 2 * u);
      });
      lancer();
    });
    conteneur.addEventListener('pointerleave', () => {
      if (!actif) return;
      activite.cible = 0;
      forces.forEach(f => { f.cible = 0; });
      lancer();
    });
  }

  function lentilles() {
    const lignes = '.barre-ligne:not([aria-hidden])';
    [
      ['#groupes-achats', lignes], ['#groupes-garde-robe', lignes],
      ['#intervalles-flux', lignes], ['#intervalles-garde-robe', lignes],
      ['#graphique-foret', lignes, { portee: 40 }], ['#graphique-spearman', lignes, { portee: 52 }],
      ['#graphique-composition', lignes], ['#graphique-categories', lignes], ['#graphique-robustesse', lignes], ['#graphique-ratios', lignes], ['#graphique-references', lignes, { portee: 40 }],
      ['#graphique-sensibilite', '.sensibilite-ligne', { portee: 50 }], ['#reperes', 'li', { portee: 52 }],
      ['#graphique-distribution', '.barre', { axe: 'x', portee: 40 }], ['#mini-histo', 'i', { axe: 'x', portee: 34 }],
      ['#barre-profils', 'i', { axe: 'x', portee: 150 }], ['#tri-variables', ':scope > div', { axe: 'x', portee: 160 }],
      ['#graphique-concentration', '.point', { axe: 'xy', portee: 60 }],
      ['#graphique-bulles', '.bulle', { axe: 'xy', portee: 90, porteur: el => el.parentNode }],
      ['#graphique-cramer', '.chaleur-cellule', { axe: 'xy', portee: 85 }],
      ['#controles', '.controle', { axe: 'xy', portee: 75 }],
      ['#choix-profils', '.choix-profil', { axe: 'xy', portee: 240 }],
    ].forEach(([sel, elements, options]) => lentille($(sel), elements, options));
  }

  /* --------------------------------------------- lumière de la souris sur les cartes */
  // Une lueur douce, dans la teinte de la carte, et le bord qui s'éclaire suivent la souris ; le bouton blanc
  // des grandes cartes se laisse un peu attirer par la souris quand elle s'en approche.
  // Les calques d'une carte ne sont créés qu'à son premier survol.
  // Tout passe par transform et opacity : le navigateur déplace des calques sans rien redessiner.
  function reflets() {
    $$('.carte').forEach(carte => {
      let calques = null;
      const creer = () => {
        calques = ['lueur', 'reflet'].map(classe => h('span', { classe, 'aria-hidden': 'true' }, h('i')));
        carte.append(...calques);
      };
      const bouton = $('.bouton-blanc', carte);
      const X = ressort(.2, 1, .05), Y = ressort(.2, 1, .05), O = ressort(.3);
      const BX = ressort(.35, .7, .05), BY = ressort(.35, .7, .05);
      let actif = false;
      const lancer = boucle(dt => {
        const encore = [X.pas(dt), Y.pas(dt), O.pas(dt), BX.pas(dt), BY.pas(dt)].some(Boolean);
        calques.forEach(calque => {
          calque.firstChild.style.transform = `translate3d(${X.x.toFixed(1)}px,${Y.x.toFixed(1)}px,0)`;
          calque.style.opacity = O.x.toFixed(3);
        });
        if (bouton) bouton.style.translate = BX.x || BY.x ? `${BX.x.toFixed(2)}px ${BY.x.toFixed(2)}px` : '';
        return encore;
      });
      const viser = (e, sauter) => {
        const r = carte.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top;
        if (sauter) { X.saut(x); Y.saut(y); } else { X.cible = x; Y.cible = y; }
        if (bouton) {
          // Position du bouton sans son déplacement actuel, pour que l'attraction ne s'emballe pas.
          const b = bouton.getBoundingClientRect();
          const dx = e.clientX - (b.left + b.width / 2 - BX.x), dy = e.clientY - (b.top + b.height / 2 - BY.x);
          const proche = Math.hypot(dx, dy) < Math.max(b.width, b.height) * .5 + 40;
          BX.cible = proche ? borne(dx * .18, -7, 7) : 0;
          BY.cible = proche ? borne(dy * .25, -5, 5) : 0;
        }
        lancer();
      };
      carte.addEventListener('pointerenter', e => {
        actif = e.pointerType === 'mouse' && !mouvementReduit();
        if (!actif) return;
        if (!calques || !calques[0].isConnected) creer();
        O.cible = 1;
        viser(e, true);
      });
      carte.addEventListener('pointermove', e => { if (actif) viser(e, false); });
      carte.addEventListener('pointerleave', () => { if (actif) { O.cible = 0; BX.cible = 0; BY.cible = 0; lancer(); } });
    });
  }

  /* ------------------------------------ goutte de verre, barre d'onglets du téléphone */
  // Au doigt : une goutte de verre suit le doigt le long de la barre et soulève l'icône dessous ;
  // en relâchant, la page sous le doigt s'ouvre (comme sur les iPhone récents). Un simple appui reste un appui.
  // Le fond de l'onglet actif glisse d'un onglet à l'autre quand on change de page.
  function goutteOnglets() {
    const barre = $('.onglets');
    const items = $$(':scope > a, :scope > button', barre);
    const goutte = h('span', { classe: 'goutte', 'aria-hidden': 'true' });
    const fond = h('span', { classe: 'onglet-fond', 'aria-hidden': 'true' });
    barre.prepend(fond, goutte);
    const G = ressort(.3, .75, .05), O = ressort(.2), F = ressort(.4, .8, .05), L = ressort(.4, 1, .05);
    let survole = null, depart = null, glisse = false, bloquerClic = false;

    const centre = el => el.offsetLeft + el.offsetWidth / 2;
    const courant = () => items.find(el => el.getAttribute('aria-current') === 'page' || el.classList.contains('actif'));
    function placer(el, x, largeur, vitesse, echelle) {
      const etirement = mouvementReduit() ? 0 : Math.min(Math.abs(vitesse) / 2600, .28);
      el.style.width = largeur.toFixed(1) + 'px';
      el.style.transform = `translate3d(${(x - largeur / 2).toFixed(2)}px,0,0) scale(${((1 + etirement) * echelle).toFixed(4)},${((1 - etirement * .45) * echelle).toFixed(4)})`;
    }
    const lancer = boucle(dt => {
      const encore = [G.pas(dt), O.pas(dt), F.pas(dt), L.pas(dt)].some(Boolean);
      placer(goutte, G.x, items[0].offsetWidth + 8, G.v, .72 + .28 * O.x);
      goutte.style.opacity = borne(O.x, 0, 1).toFixed(3);
      placer(fond, F.x, L.x, F.v, 1);
      fond.style.opacity = courant() ? '1' : '0';
      return encore;
    });
    function viserActif(sauter) {
      const el = courant();
      if (!el) return lancer();
      if (sauter) { F.saut(centre(el)); L.saut(el.offsetWidth); } else { F.cible = centre(el); L.cible = el.offsetWidth; }
      lancer();
    }
    function montrer(clientX, sauter) {
      const r = barre.getBoundingClientRect();
      const x = borne(clientX - r.left - barre.clientLeft, centre(items[0]), centre(items[items.length - 1]));
      let proche = items[0];
      for (const el of items) if (Math.abs(centre(el) - x) < Math.abs(centre(proche) - x)) proche = el;
      if (sauter || (O.cible === 0 && O.x < .05)) G.saut(x); else G.cible = x;
      O.cible = 1;
      if (survole !== proche) { survole?.classList.remove('sous-goutte'); proche.classList.add('sous-goutte'); survole = proche; }
      lancer();
    }
    function cacher() {
      O.cible = 0;
      survole?.classList.remove('sous-goutte');
      survole = null;
      depart = null;
      lancer();
    }

    barre.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse') return;
      // Sans capture, le relâchement arrive sur l'onglet sous le doigt, pas sur celui du départ.
      if (e.target.hasPointerCapture?.(e.pointerId)) e.target.releasePointerCapture(e.pointerId);
      depart = e.clientX;
      glisse = false;
      montrer(e.clientX, true);
    });
    barre.addEventListener('pointermove', e => {
      if (e.pointerType === 'mouse') return montrer(e.clientX, false);
      if (depart == null) return;
      if (Math.abs(e.clientX - depart) > 10) glisse = true;
      montrer(e.clientX, false);
    });
    barre.addEventListener('pointerup', e => {
      if (e.pointerType === 'mouse' || depart == null) return;
      const choisi = survole;
      cacher();
      if (glisse && choisi) {
        choisi.click();
        // Le navigateur envoie parfois son propre clic après un glissé : on l'ignore.
        bloquerClic = true;
        setTimeout(() => { bloquerClic = false; }, 400);
      }
    });
    barre.addEventListener('pointercancel', cacher);
    barre.addEventListener('pointerleave', cacher);
    barre.addEventListener('click', e => { if (bloquerClic) { e.preventDefault(); e.stopPropagation(); bloquerClic = false; } }, true);

    addEventListener('hashchange', () => requestAnimationFrame(() => viserActif(false)));
    $('#bouton-plus').addEventListener('click', () => requestAnimationFrame(() => viserActif(false)));
    addEventListener('resize', () => viserActif(true));
    viserActif(true);
  }

  /* -------------------------------------------------------------- aperçu */
  function apercu(D, pop, flux, COULEURS) {
    const max = Math.max(...D.distribution.map(c => c.pct));
    $('#mini-histo').replaceChildren(...D.distribution.map((c, i) => h('i', {
      classe: c.debut <= flux.mediane && flux.mediane < (c.fin ?? Infinity) ? 'mediane' : null,
      vars: { '--h': c.pct / max * 100 + '%', '--i': i },
    })));

    $('#reperes').replaceChildren(...D.reperes.map(r => h('li', {},
      h('span', { classe: 'pastille-ico' }, ico(r.icone)),
      h('div', {}, h('b', { texte: r.libelle }), h('small', { texte: r.detail })),
      h('span', { classe: 'val', texte: r.valeur }))));

    $('#barre-profils').replaceChildren(...D.profils.map((p, i) => h('i', { vars: { '--part': p.poids_pct, '--c': COULEURS[p.id], '--sur-c': surCouleur(COULEURS[p.id]), '--i': i } }, ico(p.icone))));
    $('#legende-profils').replaceChildren(...D.profils.map(p => h('span', {}, h('i', { vars: { '--c': COULEURS[p.id] } }), p.profil, h('b', { texte: pct(p.poids_pct, 0) }))));

    // Seuls le stock et le flux sont retenus (réunion du 20/11) : la penderie montre la garde-robe déclarée,
    // et les pièces achetées dans l'année prennent la couleur garance.
    const total = Math.round(pop.garde_robe), achetees = Math.round(pop.flux);
    const penderie = creerPenderie($('#penderie-apercu'), {
      capacite: Math.ceil(pop.garde_robe) + 6, hauteur: 250, graine: 2024,
    });
    legendePenderie($('#penderie-apercu-legende'), [['var(--garance)', `${nb(pop.flux)} achetées dans l’année`],
      ['var(--dort)', `${nb(pop.garde_robe - pop.flux, 0)} déjà dans la penderie`]]);
    // Un seul moment chorégraphié : les pièces se suspendent, puis celles de l'année s'allument.
    quandPremiereVisite('apercu', () => prochaineImage(() => {
      penderie.maj({ portees: total, dormantes: 0 }, { animer: true });
      apres(1150, () => {
        penderie.maj({ portees: achetees, dormantes: total - achetees, colorier: (i, st) => (st === 'portee' ? 'var(--garance)' : null) }, { animer: true, sens: -1 });
      });
    }));
  }

  // Garde-robe déclarée et garde-robe comptée lors des revues de placard (valeur citée dans la page).
  function placard(pop) {
    const el = $('#graphique-placard'), compte = Number(el.dataset.compte);
    el.replaceChildren(...[['Déclarée', pop.garde_robe, 'var(--p1)'], ['Comptée', compte, 'var(--garance)']].map(([nom, v, c]) =>
      h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: nom }),
        h('div', { classe: 'barre-piste' }, h('i', { classe: 'barre-remplie', vars: { '--v': v / compte * .74, '--couleur': c } }),
          h('span', { classe: 'barre-valeur', vars: { '--fin': v / compte * 74 + '%' }, texte: (c === 'var(--p1)' ? '' : '≈ ') + nb(v, 0) })))));
  }

  /* ----------------------------------------------------- sexe × âge (tâche 2) */
  const COULEURS_SEXE = { Hommes: 'var(--p1)', Femmes: 'var(--garance)' };

  function sexeAge(D, grandeur) {
    const el = $('#sexe-age-' + grandeur), lignes = D.tache2.sexe_age, dec = grandeur === 'flux' ? 1 : 0;
    const unite = grandeur === 'flux' ? 'pièces achetées par an' : 'pièces dans la garde-robe';
    $('#legende-sexe-age-' + grandeur).replaceChildren(...Object.entries(COULEURS_SEXE).map(([sexe, c]) =>
      h('span', {}, h('i', { vars: { '--c': c } }), sexe)));
    const max = Math.ceil(Math.max(...lignes.map(r => r[grandeur + '_max'])) * 1.15 / 10) * 10;
    const p = v => v / max * 100 + '%';
    const ages = [...new Set(lignes.map(r => r.age))];
    const rangees = ages.map(age => {
      const piste = h('div', { classe: 'barre-piste sexe-age-piste' }, ...lignes.filter(r => r.age === age).map(r => {
        const de = r[grandeur + '_min'], centre = r[grandeur + '_centre'], a = r[grandeur + '_max'];
        return h('div', { classe: 'sexe-age-rang ' + (r.sexe === 'Femmes' ? 'f' : 'h'), vars: { '--c': COULEURS_SEXE[r.sexe] } },
          h('i', { classe: 'fourchette-seg', vars: { '--de': p(de), '--l': (a - de) / max * 100 + '%' } }),
          h('b', { classe: 'fourchette-pt', vars: { '--x': p(centre) } }),
          h('span', { classe: 'fourchette-val', vars: { '--x': p(a) }, texte: nb(centre, dec) }));
      }));
      infobulle(piste, () => [age, ...lignes.filter(r => r.age === age).map(r =>
        `${r.sexe} : ${nb(r[grandeur + '_centre'], dec)} ${unite} (de ${nb(r[grandeur + '_min'], dec)} à ${nb(r[grandeur + '_max'], dec)} ; n = ${nb(r.n, 0)})`)]);
      return h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: age }), piste);
    });
    const pasAxe = max <= 40 ? 10 : max <= 100 ? 20 : 25;
    const graduations = [];
    for (let t = 0; t <= max; t += pasAxe) graduations.push(h('span', { vars: { '--x': p(t) }, texte: nb(t, 0) }));
    el.replaceChildren(...rangees, h('div', { classe: 'barre-ligne axe-ligne', 'aria-hidden': 'true' }, h('div'), h('div', { classe: 'axe-graduations' }, graduations)));
  }

  /* ---------------------------------------------- distribution des achats */
  function distribution(D, flux) {
    const el = $('#graphique-distribution');
    const classes = D.distribution;
    const dessiner = largeur => {
      const H = 290, m = { h: 56, d: 6, b: 28, g: 42 };
      const lp = largeur - m.g - m.d, hp = H - m.h - m.b;
      const xMax = 60, yMax = Math.ceil(Math.max(...classes.map(c => c.pct)) / 4) * 4;
      const x = v => m.g + v / xMax * lp, y = v => m.h + hp - v / yMax * hp;
      const svg = svgRacine(largeur, H, `Distribution des pièces achetées par an. Médiane ${nb(flux.mediane)}, moyenne ${nb(flux.moyenne)}.`);
      const grille = s('g', { classe: 'grille' }, svg);
      for (let t = 0; t <= yMax; t += 4) {
        s('line', { x1: m.g, x2: largeur - m.d, y1: y(t), y2: y(t) }, grille);
        s('text', { x: m.g - 8, y: y(t) + 4, 'text-anchor': 'end', texte: t + ESP + '%' }, svg);
      }
      for (let t = 0; t <= xMax; t += largeur < 420 ? 20 : 10) s('text', { x: x(t), y: H - 8, 'text-anchor': t === xMax ? 'end' : 'middle', texte: t === xMax ? '60 et +' : t }, svg);
      const barres = s('g', {}, svg);
      classes.forEach(c => {
        const fin = c.fin ?? xMax, x0 = x(c.debut) + 1, x1 = x(fin) - 1, yh = y(c.pct), yb = y(0), r = Math.min(3, (x1 - x0) / 2, yb - yh);
        s('path', { classe: 'barre', d: `M${x0},${yb}V${yh + r}Q${x0},${yh} ${x0 + r},${yh}H${x1 - r}Q${x1},${yh} ${x1},${yh + r}V${yb}Z` }, barres);
        const zone = s('rect', { classe: 'zone-survol', x: x(c.debut), width: x(fin) - x(c.debut), y: m.h, height: hp }, svg);
        infobulle(zone, () => [c.fin == null ? `${c.debut} pièces et plus` : `De ${c.debut} à ${c.fin} pièces`, `${pct(c.pct)} des Français`]);
      });
      // Les trois repères ont chacun leur ligne au-dessus des barres : ils ne se chevauchent pas, même sur un téléphone.
      [[flux.mediane, `médiane ${nb(flux.mediane)}`], [flux.moyenne, `moyenne ${nb(flux.moyenne)}`], [flux.p90, `9 sur 10 sous ${nb(flux.p90)}`]].forEach(([v, texte], ligne) => {
        s('line', { classe: 'reference', x1: x(v), x2: x(v), y1: 4 + ligne * 17, y2: y(0) }, svg);
        s('text', { classe: 'ref-texte', x: x(v) + 6, y: 14 + ligne * 17, texte }, svg);
      });
      el.replaceChildren(svg);
    };
    suivreLargeur(el, dessiner)();
    tableau($('#table-distribution'), ['Pièces par an', 'Part des Français'],
      classes.map(c => [c.fin == null ? `${c.debut} et plus` : `${c.debut} à ${c.fin}`, pct(c.pct)]));
  }

  /* --------------------------------------------------------- concentration */
  function concentration(D) {
    const el = $('#graphique-concentration');
    const pts = [{ x: 0, y: 0 }, ...D.concentration.map(c => ({ x: c.pct_population, y: c.pct_pieces })), { x: 100, y: 100 }];
    const dessiner = largeur => {
      const H = 180, m = { h: 8, d: 10, b: 26, g: 36 };
      const lp = largeur - m.g - m.d, hp = H - m.h - m.b;
      const x = v => m.g + v / 100 * lp, y = v => m.h + hp - v / 100 * hp;
      const svg = svgRacine(largeur, H, `Courbe de concentration : les 10 % plus gros acheteurs réalisent ${pct(pts[1].y)} des achats.`);
      const grille = s('g', { classe: 'grille' }, svg);
      [0, 50, 100].forEach(t => {
        s('line', { x1: m.g, x2: largeur - m.d, y1: y(t), y2: y(t) }, grille);
        s('text', { x: m.g - 6, y: y(t) + 4, 'text-anchor': 'end', texte: t + ESP + '%' }, svg);
        s('text', { x: x(t), y: H - 6, 'text-anchor': t === 0 ? 'start' : t === 100 ? 'end' : 'middle', texte: t + ESP + '%' }, svg);
      });
      s('line', { classe: 'egalite', x1: x(0), y1: y(0), x2: x(100), y2: y(100) }, svg);
      const chemin = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.x)},${y(p.y)}`).join('');
      s('path', { classe: 'aire', d: `${chemin}L${x(100)},${y(0)}Z` }, svg);
      s('path', { classe: 'ligne', d: chemin }, svg);
      pts.slice(1, -1).forEach(p => {
        s('circle', { classe: 'point', cx: x(p.x), cy: y(p.y), r: 4.5, remplir: 'var(--p1)' }, svg);
        const zone = s('circle', { classe: 'zone-survol', cx: x(p.x), cy: y(p.y), r: 15, tabindex: '0' }, svg);
        infobulle(zone, () => [`Les ${p.x}${ESP}% plus gros acheteurs`, `réalisent ${pct(p.y)} des achats de vêtements`]);
      });
      el.replaceChildren(svg);
    };
    suivreLargeur(el, dessiner)();
  }

  /* ------------------------------------------------- intervalles min / max */
  function intervalles(D, grandeur, el) {
    const donnees = D.intervalles.filter(r => r.id.startsWith(grandeur + '_'));
    const max = Math.ceil(Math.max(...donnees.map(r => r.haute)) * 1.3 / 10) * 10;
    const p = v => v / max * 100 + '%';
    const lignes = donnees.map(r => {
      const dec = grandeur === 'garde_robe' && r.statistique === 'Moyenne' ? 0 : 1;
      const piste = h('div', { classe: 'barre-piste fourchette-piste' },
        h('i', { classe: 'fourchette-seg', vars: { '--de': p(r.basse), '--l': (r.haute - r.basse) / max * 100 + '%' } }),
        h('b', { classe: 'fourchette-pt', vars: { '--x': p(r.centre) } }),
        h('span', { classe: 'fourchette-val', vars: { '--x': p(r.haute) }, texte: r.basse === r.haute ? nb(r.centre, dec) : `${nb(r.basse, dec)} à ${nb(r.haute, dec)}` }));
      infobulle(piste, () => [`${r.grandeur} : ${r.statistique.toLowerCase()}`, `estimation basse ${nb(r.basse, dec)}, centre ${nb(r.centre, dec)}, haute ${nb(r.haute, dec)} pièces`]);
      return h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: r.statistique.replace(/ \(.*\)/, '') }), piste);
    });
    const pasAxe = max <= 40 ? 10 : max <= 100 ? 25 : 50;
    const graduations = [];
    for (let t = 0; t <= max; t += pasAxe) graduations.push(h('span', { vars: { '--x': p(t) }, texte: nb(t, 0) }));
    el.replaceChildren(...lignes, h('div', { classe: 'barre-ligne axe-ligne', 'aria-hidden': 'true' }, h('div'), h('div', { classe: 'axe-graduations' }, graduations)));
  }

  /* ----------------------------------------------------------- groupes */
  function groupes(D, pop, mesure, choix, el) {
    const dimensions = [...new Set(D.groupes.map(g => g.dimension))];
    const cleMoy = mesure + '_moyenne', cleMed = mesure + '_mediane';
    const max = Math.max(...D.groupes.map(g => g[cleMoy])) * 1.2;
    const reference = mesure === 'flux' ? pop.flux : pop.garde_robe, dec = mesure === 'flux' ? 1 : 0;
    function afficher(dimension, animer) {
      const lignes = D.groupes.filter(g => g.dimension === dimension).map(g => {
        const piste = h('div', { classe: 'barre-piste' },
          h('i', { classe: 'barre-remplie', vars: { '--v': animer ? 0 : g[cleMoy] / max } }),
          h('i', { classe: 'barre-repere', vars: { '--x': g[cleMed] / max * 100 + '%' } }),
          h('i', { classe: 'barre-ref', vars: { '--x': reference / max * 100 + '%' } }),
          h('span', { classe: 'barre-valeur', vars: { '--fin': g[cleMoy] / max * 100 + '%' }, texte: nb(g[cleMoy], dec) }));
        infobulle(piste, () => [g.modalite, `moyenne ${nb(g[cleMoy], dec)}, médiane ${nb(g[cleMed])} pièces ; ${pct(g.poids_pct)} de la population (n = ${nb(g.n, 0)})`]);
        return h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: g.modalite }), piste);
      });
      el.replaceChildren(...lignes);
      if (animer) prochaineImage(() => lignes.forEach((l, i) => {
        const g = D.groupes.filter(x => x.dimension === dimension)[i];
        l.querySelector('.barre-remplie').style.setProperty('--v', g[cleMoy] / max);
      }));
    }
    segments(choix, dimensions.map(d => [d, d]), dimensions[0], d => afficher(d, true));
    afficher(dimensions[0], false);
  }

  /* ------------------------------- effets (régression de Poisson, tâche 2) */
  const NOMS_GRANDEURS = { flux: 'Achats (flux)', stock: 'Garde-robe (stock)' };
  const UNITES_GRANDEURS = { flux: 'de pièces achetées', stock: 'de pièces en garde-robe' };

  function facteurs(D) {
    const el = $('#graphique-foret'), bouton = $('#foret-tout');
    let voirTout = false, courante = 'flux';
    const estNet = r => r.ic_bas > 0 || r.ic_haut < 0;
    bouton.addEventListener('click', () => { voirTout = !voirTout; afficher(courante); });
    function afficher(grandeur) {
      courante = grandeur;
      const toutes = D.tache2.poisson[grandeur], nettes = toutes.filter(estNet), lignes = voirTout ? toutes : nettes;
      bouton.setAttribute('aria-expanded', String(voirTout));
      bouton.textContent = voirTout ? `Ne garder que les ${nettes.length} écarts nets` : `Voir tout : ${toutes.length} comparaisons, dont ${toutes.length - nettes.length} sans écart net`;
      $('#legende-foret').replaceChildren(
        h('span', {}, h('i', { classe: 'rond plein' }), 'écart net'),
        voirTout ? h('span', {}, h('i', { classe: 'rond' }), 'écart incertain (l’intervalle croise 0)') : '');
      const lim = Math.ceil(Math.max(...toutes.map(r => Math.max(Math.abs(r.ic_bas), Math.abs(r.ic_haut)))) / 10) * 10;
      const pos = v => (v + lim) / (2 * lim) * 100;
      const blocs = [];
      let dimension = null;
      for (const r of lignes) {
        if (r.dimension !== dimension) {
          dimension = r.dimension;
          blocs.push(h('div', { classe: 'foret-dimension' }, h('b', { texte: r.dimension }), h('span', { texte: ` référence : ${r.reference}` })));
        }
        const net = estNet(r);
        // L'étiquette va du côté où il reste de la place, pour ne jamais sortir du graphique.
        const cote = r.effet_pct >= 0 ? (pos(r.ic_haut) < 80 ? 'droite' : 'gauche') : (pos(r.ic_bas) > 20 ? 'gauche' : 'droite');
        const piste = h('div', { classe: 'barre-piste foret-piste' + (net ? ' net' : '') },
          h('i', { classe: 'ecart-zero', vars: { '--x': '50%' } }),
          h('i', { classe: 'foret-ic', vars: { '--de': pos(r.ic_bas) + '%', '--l': pos(r.ic_haut) - pos(r.ic_bas) + '%' } }),
          h('b', { classe: 'foret-point', vars: { '--x': pos(r.effet_pct) + '%' } }),
          h('span', { classe: 'foret-val ' + cote, vars: { '--x': pos(cote === 'droite' ? r.ic_haut : r.ic_bas) + '%' }, texte: signe(r.effet_pct) + ESP + '%' }));
        infobulle(piste, () => [`${r.modalite} (référence : ${r.reference})`,
          `${signe(r.effet_pct)} % ${UNITES_GRANDEURS[grandeur]} (rapport de taux ×${nb(r.rapport, 2)}) ; intervalle de confiance de ${signe(r.ic_bas)} à ${signe(r.ic_haut)} % ; n = ${nb(r.n, 0)}`]);
        blocs.push(h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: r.modalite }), piste));
      }
      const axe = h('div', { classe: 'axe-graduations' }, [-lim, -lim / 2, 0, lim / 2, lim].map(v => h('span', { vars: { '--x': pos(v) + '%' }, texte: signe(v, 0) + ESP + '%' })));
      el.replaceChildren(...blocs, h('div', { classe: 'barre-ligne axe-ligne', 'aria-hidden': 'true' }, h('div'), axe));
      importance(grandeur);
    }

    // Importance de chaque variable : déviance expliquée perdue quand on la retire du modèle.
    function importance(grandeur) {
      const lignes = [...D.tache2.importance].sort((a, b) => a[grandeur + '_rang'] - b[grandeur + '_rang']);
      const max = Math.max(...D.tache2.importance.flatMap(r => [r.flux_points, r.stock_points]));
      $('#graphique-importance').replaceChildren(...lignes.map(r => {
        const v = r[grandeur + '_points'];
        const piste = h('div', { classe: 'barre-piste' },
          h('i', { classe: 'barre-remplie', vars: { '--v': v / max * 0.82 } }),
          h('span', { classe: 'barre-valeur', vars: { '--fin': v / max * 82 + '%' }, texte: nb(v, 1) + ' pt' }));
        infobulle(piste, () => [`${r[grandeur + '_rang']}. ${r.variable}`, `${nb(v, 2)} point(s) de déviance expliquée perdus sans cette variable (${NOMS_GRANDEURS[grandeur].toLowerCase()})`]);
        return h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: r.variable.replace('socioprof', 'socio\u00ADprof') }), piste);
      }));
    }
    segments($('#choix-grandeur'), Object.entries(NOMS_GRANDEURS), 'flux', afficher);
    afficher('flux');
  }

  /* ------------------------------------- contrôle sans les répondants signalés */
  function sansSignales(D) {
    const S = D.tache2.sans_signales;
    const garder = ['Moyenne (valeur centrale)', 'Moyenne – Hommes', 'Moyenne – Femmes'];
    const lignes = S.lignes.filter(r => garder.includes(r.statistique));
    const max = Math.max(...lignes.map(r => Math.max(r.tous, r.sans)));
    const nom = r => `${r.indicateur === 'Flux' ? 'Achats' : 'Garde-robe'}${r.statistique === garder[0] ? '' : ', ' + r.statistique.split(' – ')[1].toLowerCase()}`;
    $('#graphique-signales').replaceChildren(...lignes.map(r => {
      const dec = r.indicateur === 'Flux' ? 1 : 0;
      const piste = h('div', { classe: 'barre-piste' },
        h('i', { classe: 'barre-remplie', vars: { '--v': r.sans / max * 0.8 } }),
        h('i', { classe: 'barre-ref', vars: { '--x': r.tous / max * 80 + '%' } }),
        h('span', { classe: 'barre-valeur', vars: { '--fin': Math.max(r.sans, r.tous) / max * 80 + '%' }, texte: `${nb(r.tous, dec)} → ${nb(r.sans, dec)}` }));
      infobulle(piste, () => [nom(r), `${nb(r.tous, dec)} avec tous les répondants, ${nb(r.sans, dec)} sans les signalés (n = ${nb(S.n, 0)})`]);
      return h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: nom(r) }), piste);
    }));
  }

  /* ------------------------------------------------------ Spearman */
  function spearman(D) {
    const el = $('#graphique-spearman');
    const lim = 0.6;
    const liens = [...D.spearman].sort((a, b) => Math.abs(b.rho) - Math.abs(a.rho)).slice(0, 12);
    // L'axe ne descend sous zéro que si un des liens montrés est négatif.
    const min = liens.some(c => c.rho < 0) ? -lim : 0;
    const pos = v => (v - min) / (lim - min) * 100;
    $('#legende-spearman').replaceChildren(
      h('span', {}, h('i', { vars: { '--c': 'var(--p1)' } }), 'montent ensemble'),
      min < 0 ? h('span', {}, h('i', { vars: { '--c': 'var(--p5)' } }), 'en sens contraire') : '');
    const lignes = liens.map(c => {
      const positif = c.rho >= 0;
      const piste = h('div', { classe: 'barre-piste spearman-piste' },
        h('i', { classe: 'ecart-zero', vars: { '--x': pos(0) + '%' } }),
        h('i', { classe: 'sp-barre ' + (positif ? 'positive' : 'negative'), vars: { '--de': pos(Math.min(0, c.rho)) + '%', '--l': Math.abs(pos(c.rho) - pos(0)) + '%' } }),
        h('span', { classe: 'sp-val ' + (positif ? 'droite' : 'gauche'), vars: { '--x': pos(c.rho) + '%' }, texte: signe(c.rho, 2) }));
      infobulle(piste, () => [`${c.var_a} et ${c.var_b}`, `ρ = ${nb(c.rho, 3)} ; n = ${nb(c.n, 0)}`]);
      return h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: `${c.var_a} ↔ ${c.var_b}` }), piste);
    });
    el.replaceChildren(...lignes);
  }

  /* ---------------------------------------------------------- V de Cramér */
  function cramer(D) {
    const el = $('#graphique-cramer');
    const lignes = [...new Set(D.cramer.map(c => c.profil))];
    const colonnes = [...new Set(D.cramer.map(c => c.consommation))];
    const seuils = [0.05, 0.1, 0.15, 0.2, 0.25];
    const classe = v => 's' + seuils.filter(t => v >= t).length;
    el.style.gridTemplateColumns = `minmax(130px, 1.6fr) repeat(${colonnes.length}, minmax(64px, 1fr))`;
    const cellules = [h('div')];
    colonnes.forEach(c => cellules.push(h('div', { classe: 'chaleur-col-nom', texte: c.replace('coresponsable', 'co\u00ADrespon\u00ADsable') })));
    for (const l of lignes) {
      cellules.push(h('div', { classe: 'chaleur-ligne-nom', texte: l }));
      for (const c of colonnes) {
        const d = D.cramer.find(x => x.profil === l && x.consommation === c);
        const cel = h('div', { classe: 'chaleur-cellule ' + classe(d.v), tabindex: '0', role: 'img', 'aria-label': `${l} et ${c} : V = ${nb(d.v, 3)}`, texte: nb(d.v, 2) });
        infobulle(cel, () => [`${l} × ${c}`, `V de Cramér = ${nb(d.v, 3)} ; n = ${nb(d.n, 0)}`]);
        cellules.push(cel);
      }
    }
    el.replaceChildren(...cellules);
    $('#echelle-cramer').replaceChildren(h('span', { texte: 'V faible' }),
      h('span', { classe: 'echelle-degrade' }, [0, 1, 2, 3, 4, 5].map(i => h('i', { classe: 's' + i }))),
      h('span', { texte: 'V ≥ 0,25' }));
    // Écran étroit : on prévient que le tableau continue à droite.
    const cadre = el.parentNode;
    new ResizeObserver(() => { $('#indice-cramer').hidden = cadre.scrollWidth <= cadre.clientWidth + 12; }).observe(cadre);
  }

  /* ------------------------------- profils : catégories, duel, robustesse, pistes */
  const GRANDEURS = [['flux', 'Achats par an'], ['stock', 'Garde-robe']];

  // Les huit catégories de vêtements du profil choisi, comparées à l'ensemble.
  function categoriesProfil(D, P, COULEURS) {
    let grandeur = 'flux', choisi = null;
    const dec = () => (grandeur === 'flux' ? 1 : 0);
    const lignes = D.categories.map(c => {
      const piste = h('div', { classe: 'barre-piste compo-piste' },
        h('i', { classe: 'barre-remplie', vars: { '--v': 0 } }), h('i', { classe: 'compo-total', vars: { '--v': 0 } }), h('span', { classe: 'barre-valeur' }));
      infobulle(piste, () => [c.nom, `${nb(c[grandeur][choisi])} pièces chez les « ${P[choisi].profil} », ${nb(c[grandeur].total)} pour l’ensemble`]);
      return { c, piste, ligne: h('div', { classe: 'barre-ligne categorie-ligne' }, h('div', { classe: 'barre-nom' }, dessinVetement(c.forme), c.nom), piste) };
    });
    $('#graphique-categories').replaceChildren(...lignes.map(l => l.ligne));
    function maj(id = choisi) {
      choisi = id;
      const p = P[id];
      // Même échelle pour les cinq profils : on voit les barres grandir d'un profil à l'autre.
      const max = Math.max(...D.categories.flatMap(c => D.profils.map(q => c[grandeur][q.id]))) * 1.2;
      $('#categories-sous-titre').textContent = `« ${p.profil} » comparé à l’ensemble, en pièces`;
      $('#legende-categories').replaceChildren(h('span', {}, h('i', { vars: { '--c': COULEURS[id] } }), p.profil),
        h('span', {}, h('i', { classe: 'trait', vars: { '--c': 'var(--encre-3)' } }), 'Ensemble'));
      lignes.forEach(({ c, piste, ligne }) => {
        const v = c[grandeur][id], total = c[grandeur].total, [barre, trait, valeur] = piste.children;
        ligne.style.setProperty('--c', COULEURS[id]);
        barre.style.setProperty('--couleur', COULEURS[id]);
        barre.style.setProperty('--v', v / max);
        trait.style.setProperty('--v', total / max);
        valeur.style.setProperty('--fin', Math.max(v, total) / max * 100 + '%');
        valeur.textContent = nb(v, dec());
      });
      const tri = [...D.categories].sort((a, b) => b[grandeur][id] - a[grandeur][id]);
      const ecart = c => c[grandeur][id] / c[grandeur].total;
      const marquant = [...D.categories].sort((a, b) => Math.abs(Math.log(ecart(b))) - Math.abs(Math.log(ecart(a))))[0];
      $('#categories-texte').replaceChildren('En tête : ', h('b', { texte: tri[0].nom.toLowerCase() }), ` (${nb(tri[0][grandeur][id], dec())}). Plus grand écart avec l’ensemble : `,
        h('b', { texte: marquant.nom.toLowerCase() }), `, ×${nb(ecart(marquant), 1)}.`);
    }
    segments($('#choix-categories'), GRANDEURS, grandeur, v => { grandeur = v; maj(); });
    tableau($('#table-categories'), ['Catégorie', 'Indicateur', ...D.profils.map(p => p.profil), 'Ensemble'],
      GRANDEURS.flatMap(([g, nom]) => D.categories.map(c => [c.nom, nom, ...D.profils.map(p => c[g][p.id]), c[g].total])));
    return maj;
  }

  // Deux profils face à face : chaque ligne a sa propre échelle, commune aux cinq profils.
  function duel(D, P, COULEURS) {
    const mesures = [
      ['Part des Français', p => p.poids_pct, v => pct(v, 0)],
      ['Achats par an', p => p.flux_moyenne, v => nb(v)],
      ['Garde-robe', p => p.garde_robe, v => nb(v, 0)],
      ['Pièces portées couramment', p => p.portees, v => nb(v)],
      ['Budget annuel médian', p => p.budget_mediane, euros],
      ['Part d’occasion', p => p.pct_occasion, v => pct(v, 0)],
      ['Clients de l’ultra fast fashion', p => p.pct_uff, v => pct(v, 0)],
      ['Achètent au moins chaque mois', p => p.frequences[0] + p.frequences[1], v => pct(v, 0)],
    ];
    const listes = { a: $('#duel-a'), b: $('#duel-b') };
    const choix = { a: D.profils[0].id, b: D.profils[D.profils.length - 1].id };
    for (const cote of ['a', 'b']) {
      listes[cote].replaceChildren(...D.profils.map(p => h('option', { value: p.id, texte: p.profil })));
      listes[cote].addEventListener('change', () => {
        const autre = cote === 'a' ? 'b' : 'a', ancien = choix[cote];
        choix[cote] = listes[cote].value;
        if (choix[autre] === choix[cote]) choix[autre] = ancien;   // le même profil des deux côtés : on échange
        maj();
      });
    }
    const lignes = mesures.map(([nom]) => {
      const cellules = { a: h('span', { classe: 'duel-val' }), barreA: h('i', { classe: 'duel-barre a' }), barreB: h('i', { classe: 'duel-barre b' }), b: h('span', { classe: 'duel-val' }) };
      const ligne = h('div', { classe: 'duel-ligne' }, cellules.a, h('div', { classe: 'duel-piste' }, cellules.barreA),
        h('span', { classe: 'duel-nom', texte: nom }), h('div', { classe: 'duel-piste' }, cellules.barreB), cellules.b);
      return { ligne, cellules };
    });
    $('#graphique-duel').replaceChildren(...lignes.map(l => l.ligne));
    function maj() {
      for (const cote of ['a', 'b']) {
        listes[cote].value = choix[cote];
        $('#duel-cote-' + cote).style.setProperty('--c', COULEURS[choix[cote]]);
      }
      mesures.forEach(([, lire, format], i) => {
        const max = Math.max(...D.profils.map(lire)), c = lignes[i].cellules;
        for (const [cote, barre] of [['a', c.barreA], ['b', c.barreB]]) {
          const v = lire(P[choix[cote]]);
          c[cote].textContent = format(v);
          barre.style.setProperty('--c', COULEURS[choix[cote]]);
          barre.style.setProperty('--v', v / max);
        }
      });
    }
    maj();
  }

  // Les profils refaits sans les répondants signalés.
  function robustesse(D, P, COULEURS) {
    $('#legende-robustesse').replaceChildren(h('span', {}, h('i', { classe: 'rond plein neutre' }), 'tous les répondants'), h('span', {}, h('i', { classe: 'rond' }), 'sans les signalés'));
    function afficher(g) {
      const dec = g === 'flux' ? 1 : 0;
      const max = Math.max(...D.robustesse.map(r => r[g + '_tous'])) * 1.35, x = v => v / max * 100 + '%';
      $('#graphique-robustesse').replaceChildren(...D.robustesse.map(r => {
        const tous = r[g + '_tous'], sans = r[g + '_sans'], de = Math.min(tous, sans), a = Math.max(tous, sans);
        const piste = h('div', { classe: 'barre-piste robuste-piste', vars: { '--c': COULEURS[r.id] } },
          h('i', { classe: 'fourchette-seg', vars: { '--de': x(de), '--l': (a - de) / max * 100 + '%' } }),
          h('b', { classe: 'fourchette-pt', vars: { '--x': x(tous) } }), h('b', { classe: 'fourchette-pt vide', vars: { '--x': x(sans) } }),
          h('span', { classe: 'fourchette-val', vars: { '--x': x(a) }, texte: `${nb(tous, dec)} → ${nb(sans, dec)}` }));
        infobulle(piste, () => [P[r.id].profil, `${nb(tous, dec)} pièces avec tous les répondants, ${nb(sans, dec)} sans les signalés ; part de la population : ${pct(r.part_tous, 0)} → ${pct(r.part_sans, 0)}`]);
        return h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: P[r.id].profil }), piste);
      }));
      const baisse = r => 1 - r[g + '_sans'] / r[g + '_tous'];
      const pire = [...D.robustesse].sort((a, b) => baisse(b) - baisse(a))[0];
      $('#robustesse-texte').replaceChildren('Les mêmes cinq profils reviennent, dans le même ordre d’achats. Le plus touché : ', h('b', { texte: P[pire.id].profil.toLowerCase() }), ` (−${pct(baisse(pire) * 100, 0)}).`);
    }
    segments($('#choix-robustesse'), GRANDEURS, 'flux', afficher);
    afficher('flux');
  }

  // Pourquoi ces profils : la piste écartée donne cinq groupes presque identiques, la piste retenue cinq groupes distincts.
  function pistes(D, COULEURS) {
    const max = Math.max(...D.profils.map(p => p.flux_moyenne));
    const colonnes = (titre, sous, groupes, classe) => h('div', { classe: 'piste-essai ' + classe }, h('b', { texte: titre }), h('span', { texte: sous }),
      h('div', { classe: 'colonnes' }, groupes.map(g => {
        const col = h('div', { classe: 'colonne', vars: { '--c': g.couleur } }, h('span', { texte: nb(g.v) }), h('i', { vars: { '--h': g.v / max } }));
        infobulle(col, () => [g.nom, `${nb(g.v)} pièces achetées par an ; ${pct(g.part, 0)} des Français`]);
        return col;
      })));
    $('#graphique-pistes').replaceChildren(
      colonnes('Écartée : qui on est', 'sexe, âge, budget, niveau de vie', D.piste_ecartee.groupes.map((g, i) => ({ nom: `Groupe ${i + 1}`, v: g.flux_moyenne, part: g.poids_pct, couleur: 'var(--trait-fort)' })), 'ecartee'),
      colonnes('Retenue : comment on achète', 'quantités, budget, fréquence, enseignes', D.profils.map(p => ({ nom: p.profil, v: p.flux_moyenne, part: p.poids_pct, couleur: COULEURS[p.id] })), 'retenue'));
  }

  /* -------------------------------------------------------------- profils */
  function profils(D, P, COULEURS) {
    let choisi = D.profils.reduce((a, b) => (b.poids_pct > a.poids_pct ? b : a)).id;
    const ids = D.profils.map(p => p.id);
    const capacite = Math.ceil(Math.max(...D.profils.map(p => p.garde_robe))) + 4;
    const penderie = creerPenderie($('#penderie-profil'), { capacite, hauteur: 205, graine: 31 });
    const heros = $('#heros-profil');

    const boutons = D.profils.map(p => h('button', {
      type: 'button', classe: 'choix-profil', vars: { '--c': COULEURS[p.id], '--sur-c': surCouleur(COULEURS[p.id]) }, 'aria-pressed': 'false', onclick: () => choisir(p.id),
    }, h('span', { classe: 'pastille-ico' }, ico(p.icone)),
    h('div', {}, h('b', { texte: p.profil }), h('span', { texte: `${pct(p.poids_pct, 0)} des Français` })),
    h('div', { classe: 'mini-flux' }, nb(p.flux_moyenne), h('small', { texte: ' pièces / an' }))));
    $('#choix-profils').replaceChildren(...boutons);

    const dessinerBulles = suivreLargeur($('#graphique-bulles'), bulles);
    const dims = [...new Set(D.composition.map(c => c.dimension))];
    const MARQUANTS = 'Marquants';
    let dimension = MARQUANTS, lignesCompo = [];
    const majCategories = categoriesProfil(D, P, COULEURS);
    duel(D, P, COULEURS);
    robustesse(D, P, COULEURS);
    pistes(D, COULEURS);

    function choisir(id, premier = false) {
      const ancien = P[choisi];
      choisi = id;
      const p = P[id], rang = ids.indexOf(id) + 1, ic = D.bootstrap[id];
      boutons.forEach((b, i) => b.setAttribute('aria-pressed', String(ids[i] === id)));
      heros.style.setProperty('--c', COULEURS[id]);
      $('#vue-profils').style.setProperty('--teinte', COULEURS[id]);
      heros.style.setProperty('--eclat', eclat(COULEURS[id]));
      $('#profil-badge').replaceChildren(ico(p.icone), `Profil ${rang} sur ${D.profils.length}`);
      $('#profil-part').textContent = `${pct(p.poids_pct, 0)} des Français, n = ${nb(p.n, 0)}`;
      $('#profil-nom').textContent = p.profil;
      $('#profil-traits').textContent = p.traits;
      const mesure = (dt, valeur, petit) => h('div', {}, h('dt', { texte: dt }), h('dd', {}, h('span', { classe: 'compte', texte: valeur }), petit ? h('small', { texte: petit }) : null));
      $('#profil-mesures').replaceChildren(
        mesure('Achats par an', nb(p.flux_moyenne), `de ${nb(p.flux_min)} à ${nb(p.flux_max)} ; IC ${nb(ic.flux_ic[0])}–${nb(ic.flux_ic[1])}`),
        mesure('Garde-robe', nb(p.garde_robe, 0), 'pièces déclarées'),
        mesure('Budget médian', euros(p.budget_mediane), `moyenne ${euros(p.budget_moyenne)}`),
        mesure('Occasion', pct(p.pct_occasion, 0), 'des pièces achetées'));
      if (!premier) $$('#profil-mesures .compte').forEach(c => compter(c, 600));
      // Flux et stock seulement : les pièces achetées dans l'année en blanc, le reste de la garde-robe en transparence.
      const achetees = Math.round(p.flux_moyenne);
      penderie.maj({ portees: achetees, dormantes: Math.round(p.garde_robe) - achetees, colorier: (i, st) => (st === 'portee' ? '#fff' : null) },
        { animer: !premier, sens: ancien && p.garde_robe < ancien.garde_robe ? -1 : 1 });
      $('#penderie-profil').setAttribute('aria-label', `Penderie du profil ${p.profil} : ${nb(p.garde_robe, 0)} pièces, dont ${nb(p.flux_moyenne)} achetées dans l’année.`);
      legendePenderie($('#penderie-profil-legende'), [['#fff', `${nb(p.flux_moyenne)} achetées dans l’année`],
        ['var(--dort-carte)', `${nb(p.garde_robe - p.flux_moyenne, 0)} déjà dans la penderie`]]);
      $('#composition-sous-titre').textContent = `« ${p.profil} » comparé à l'ensemble`;
      dessinerBulles();
      majCategories(id);
      if (dimension === MARQUANTS) construireComposition(); else majComposition();
    }

    function bulles(largeur) {
      const el = $('#graphique-bulles');
      const H = Math.round(borne(largeur * 0.62, 260, 380)), m = { h: 18, d: 16, b: 40, g: 44 };
      const lp = largeur - m.g - m.d, hp = H - m.h - m.b;
      const xMax = 30, yMin = 40, yMax = 135;
      const x = v => m.g + v / xMax * lp, y = v => m.h + hp - (v - yMin) / (yMax - yMin) * hp;
      const k = Math.min(54, largeur / 11);
      const svg = svgRacine(largeur, H, 'Pièces achetées par an et garde-robe des cinq profils.');
      const grille = s('g', { classe: 'grille' }, svg);
      for (let t = 0; t <= xMax; t += 5) {
        s('line', { x1: x(t), x2: x(t), y1: m.h, y2: m.h + hp }, grille);
        s('text', { x: x(t), y: H - 22, 'text-anchor': 'middle', texte: t }, svg);
      }
      for (let t = 40; t <= 120; t += 20) {
        s('line', { x1: m.g, x2: largeur - m.d, y1: y(t), y2: y(t) }, grille);
        s('text', { x: m.g - 8, y: y(t) + 4, 'text-anchor': 'end', texte: t }, svg);
      }
      s('text', { x: m.g + lp / 2, y: H - 4, 'text-anchor': 'middle', texte: 'pièces achetées par an' }, svg);
      s('text', { x: m.g, y: m.h - 6, texte: 'garde-robe' }, svg);
      for (const p of D.profils) {
        const r = Math.sqrt(p.poids_pct / 100) * k, cx = x(p.flux_moyenne), cy = y(p.garde_robe);
        const g = s('g', { tabindex: '0', role: 'button', 'aria-label': `${p.profil} : ${nb(p.flux_moyenne)} pièces par an, ${nb(p.garde_robe)} en garde-robe`, 'aria-pressed': String(p.id === choisi) }, svg);
        const cercle = s('circle', { classe: 'bulle', cx, cy, r, remplir: COULEURS[p.id], 'stroke-width': p.id === choisi ? 3 : 2 }, g);
        if (p.id === choisi) cercle.style.stroke = 'var(--encre)';
        const ic = D.bootstrap[p.id];
        s('path', { classe: 'ic', d: `M${x(ic.flux_ic[0])},${cy}H${x(ic.flux_ic[1])}M${cx},${y(ic.garde_robe_ic[0])}V${y(ic.garde_robe_ic[1])}` }, g);
        // Nom à droite (2e et 4e profils), à gauche (dernier) ou au-dessus : les bulles voisines ne cachent pas les noms.
        const place = p.ordre === D.profils.length ? 'gauche' : p.ordre % 2 ? 'haut' : 'droite';
        const debordant = place === 'droite' && cx + r + 7 + p.profil.length * 7.2 > largeur;   // écran étroit : deux lignes
        const mots = p.profil.split(' '), coupe = debordant && mots.length > 1 ? [mots[0], mots.slice(1).join(' ')] : [p.profil];
        coupe.forEach((texte, ligne) => s('text', { classe: 'bulle-texte', x: { gauche: cx - r - 7, droite: cx + r + 7, haut: Math.max(cx, m.g + p.profil.length * 3.6 + 4) }[place], y: (place === 'haut' ? cy - r - 8 : cy + 4) + (coupe.length > 1 ? 4 : 0) + ligne * 15 - (p.ordre === 1 && largeur < 420 ? 12 : 0),
          'text-anchor': { gauche: 'end', droite: 'start', haut: 'middle' }[place], texte }, g));
        g.addEventListener('click', () => choisir(p.id));
        g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choisir(p.id); } });
        infobulle(g, () => [p.profil, `${nb(p.flux_moyenne)} pièces par an ; ${nb(p.garde_robe)} en garde-robe ; ${pct(p.poids_pct, 0)} des Français`]);
      }
      el.replaceChildren(svg);
    }

    // « Marquants » : les modalités où le profil choisi s'éloigne le plus de l'ensemble (en points).
    function modalites() {
      if (dimension !== MARQUANTS) return D.composition.filter(c => c.dimension === dimension);
      // Hommes et femmes disent la même chose : on ne garde que la plus présente des deux.
      const utile = c => c.modalite !== 'Non renseigné' && !(c.dimension === 'Sexe' && c[choisi] < c.total);
      return D.composition.filter(utile)
        .sort((a, b) => Math.abs(b[choisi] - b.total) - Math.abs(a[choisi] - a.total)).slice(0, 8);
    }
    const nomModalite = c => (dimension === MARQUANTS && c.dimension === 'Niveau de vie' ? 'Revenu : ' + c.modalite.toLowerCase() : c.modalite);
    function construireComposition() {
      lignesCompo = modalites().map(c => {
        const piste = h('div', { classe: 'barre-piste compo-piste' },
          h('i', { classe: 'barre-remplie', vars: { '--v': 0 } }), h('i', { classe: 'compo-total', vars: { '--v': 0 } }), h('span', { classe: 'barre-valeur' }));
        infobulle(piste, () => [c.modalite, `${pct(c[choisi], 0)} du profil « ${P[choisi].profil} » ; ${pct(c.total, 0)} de l’ensemble`]);
        return { c, piste, ligne: h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: nomModalite(c) }), piste) };
      });
      $('#graphique-composition').replaceChildren(...lignesCompo.map(l => l.ligne));
      prochaineImage(majComposition);
    }
    function majComposition() {
      const donnees = lignesCompo.map(l => l.c);
      const max = Math.max(...donnees.flatMap(c => ids.map(id => c[id]).concat(c.total))) * 1.3;
      $('#legende-composition').replaceChildren(
        h('span', {}, h('i', { vars: { '--c': COULEURS[choisi] } }), P[choisi].profil),
        h('span', {}, h('i', { classe: 'trait', vars: { '--c': 'var(--encre-3)' } }), 'Ensemble'));
      lignesCompo.forEach(({ c, piste }) => {
        const [barre, total, valeur] = piste.children;
        barre.style.setProperty('--couleur', COULEURS[choisi]);
        barre.style.setProperty('--v', c[choisi] / max);
        total.style.setProperty('--v', c.total / max);
        valeur.style.setProperty('--fin', Math.max(c[choisi], c.total) / max * 100 + '%');
        valeur.textContent = pct(c[choisi], 0);
      });
    }
    segments($('#choix-composition'), [MARQUANTS, ...dims].map(d => [d, ({ 'Catégorie socioprofessionnelle': 'CSP', 'Aisance budgétaire': 'Budget', "Taille de l'agglomération": 'Commune' })[d] || d]), dimension,
      d => { dimension = d; construireComposition(); });
    choisir(choisi, true);

    tableau($('#table-profils'), ['Profil', 'Part (%)', 'n', 'Achats min', 'Achats moyenne', 'Achats max', 'Garde-robe', 'Budget médian (€)', 'Occasion (%)'],
      D.profils.map(p => [p.profil, p.poids_pct, p.n, p.flux_min, p.flux_moyenne, p.flux_max, p.garde_robe, p.budget_mediane, p.pct_occasion]));

    const fluxMax = Math.max(...D.sensibilite.flatMap(k => k.groupes.map(g => g.flux_moyenne)));
    $('#graphique-sensibilite').replaceChildren(...D.sensibilite.map(k => {
      const retenu = k.K === D.profils.length;
      const barre = h('div', { classe: 'segmentee' }, k.groupes.map(g => {
        const etape = 1 + Math.min(4, Math.floor(g.flux_moyenne / fluxMax * 5));
        const seg = h('div', { classe: 's' + etape + (g.poids_pct < 8 ? ' etroit' : ''), vars: { '--part': g.poids_pct }, tabindex: '0' }, h('b', { texte: nb(g.flux_moyenne) }));
        infobulle(seg, () => [`${k.K} groupes`, `un groupe de ${pct(g.poids_pct, 0)} de la population, ${nb(g.flux_moyenne)} pièces achetées par an`]);
        return seg;
      }));
      return h('div', { classe: 'sensibilite-ligne' + (retenu ? ' retenu' : '') },
        h('div', { classe: 'barre-nom' }, h('b', { texte: `${k.K} groupes` + (retenu ? ' (retenu)' : '') }), h('span', { texte: `stabilité : ${nb(k.stabilite, 2)}` })), barre);
    }));
  }

  /* --------------------------------------------------------------- impact */
  function impact(D, pop, climat, COULEURS) {
    const piecesLimite = 365 / climat;
    const penderie = creerPenderie($('#penderie-impact'), { capacite: Math.ceil(pop.portees) + 1, hauteur: 170, graine: 145 });
    quandPremiereVisite('impact', () => prochaineImage(() => penderie.maj(
      { portees: pop.portees, dormantes: 0, colorier: i => (i < Math.round(piecesLimite) ? '#fff' : 'var(--dort-carte)') }, { animer: true })));

    // Un tableau : une ligne par profil, le ratio climat en barre, la limite (R = 1) en rouge.
    const ratio = portees => climat * portees / 365;
    const lignes = [...D.scenarios.map(sc => ({ ...sc, couleur: COULEURS[sc.scenario] })),
      { nom: 'Ensemble', icone: 'utilisateurs', poids_pct: 100, flux_moyenne: pop.flux, garde_robe: pop.garde_robe, portees: pop.portees, ensemble: true }];
    const max = Math.max(...lignes.map(l => ratio(l.portees))) * 1.16;
    const entetes = [['Profil'], ['Achats par an', 'n large'], ['Garde-robe', 'n large'], ['Pièces portées', 'n'], ['Jours de port par pièce', 'n jours'], ['Ratio climat (limite : 1)', 'ratio']];
    $('#scenarios').replaceChildren(
      h('thead', {}, h('tr', {}, entetes.map(([texte, classe]) => h('th', { scope: 'col', classe, texte })))),
      h('tbody', {}, lignes.map(l => {
        const R = ratio(l.portees), c = l.couleur || 'var(--encre-3)';
        const fourchette = l.ensemble ? null : h('small', { texte: `de ${nb(l.flux_min)} à ${nb(l.flux_max)}` });
        return h('tr', { classe: l.ensemble ? 'ensemble' : null, vars: { '--c': c, '--sur-c': l.couleur ? surCouleur(l.couleur) : 'var(--carte)' } },
          h('th', { scope: 'row' }, h('div', { classe: 'scenario-nom' }, h('span', { classe: 'pastille-ico' }, ico(l.icone)), h('span', {}, l.nom, h('small', { texte: `${pct(l.poids_pct, 0)} des Français` })))),
          h('td', { classe: 'n large' }, nb(l.flux_moyenne), fourchette),
          h('td', { classe: 'n large', texte: nb(l.garde_robe, 0) }),
          h('td', { classe: 'n', texte: nb(l.portees) }),
          h('td', { classe: 'n jours', texte: nb(365 / l.portees, 0) }),
          h('td', { classe: 'ratio' }, h('div', { classe: 'barre-piste' }, h('i', { classe: 'barre-remplie', vars: { '--v': R / max, '--couleur': c } }),
            h('i', { classe: 'barre-ref', vars: { '--x': 1 / max * 100 + '%' } }), h('span', { classe: 'barre-valeur', vars: { '--fin': R / max * 100 + '%' }, texte: nb(R) }))));
      })));
  }

  /* ----------------------------------------------------- simulateur AESA */
  function simulateur(D, pop) {
    const A = D.aesa;
    const curseurPieces = $('#curseur-pieces'), curseurSimult = $('#curseur-simultanees');
    const dixieme = v => Math.round(v * 10) / 10;   // pas du curseur : le même chiffre que dans le reste de la page
    const etat = { pieces: dixieme(pop.portees), simultanees: 1, production: A.productions[0].cle };
    const lignes = {};
    const pos = r => (Math.log10(borne(r, 1e-3, 100)) + 3) / 5 * 100;
    const penderie = creerPenderie($('#penderie-aesa'), { capacite: 120, hauteur: 150, graine: 146 });

    const axe = h('div', { classe: 'barre-ligne', 'aria-hidden': 'true' }, h('div', { classe: 'barre-nom' }),
      h('div', { classe: 'axe-graduations' }, [0.001, 0.01, 0.1, 1, 10, 100].map(v =>
        h('span', { classe: v === 1 ? 'limite-texte' : null, vars: { '--x': pos(v) + '%' }, texte: v === 1 ? 'limite' : nb(v, 3) }))),
      h('div', { classe: 'ratio-val', texte: 'R' }));
    $('#graphique-ratios').replaceChildren(axe, ...A.categories.map(c => {
      const piste = h('div', { classe: 'barre-piste ratio-piste' },
        h('i', { classe: 'limite-1', vars: { left: pos(1) + '%' } }), h('i', { classe: 'ratio-seg' }), h('b', { classe: 'ratio-point' }));
      const valeur = h('div', { classe: 'ratio-val' });
      infobulle(piste, () => [c.nom, `R = ${nb(lignes[c.cle].r, 3)} (${c.unite}). La catégorie reste dans sa part de l'espace sûr si R ≤ 1.`]);
      lignes[c.cle] = { piste, valeur, r: 0 };
      return h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom' }, ico(c.icone), c.nom), piste, valeur);
    }));

    function calculer() {
      const facteurs = A.productions.find(pr => pr.cle === etat.production).facteurs;
      const jours = Math.min(365, 365 * etat.simultanees / etat.pieces);
      let pire = null, joursLimite = 0;
      for (const c of A.categories) {
        const k = c.jours_limite * facteurs[c.cle];
        const r = k / jours;
        lignes[c.cle].r = r;
        joursLimite = Math.max(joursLimite, k);
        if (!pire || r > pire.r) pire = { ...c, r };
        const [, seg, point] = lignes[c.cle].piste.children;
        const x = pos(r), x1 = pos(1), depasse = r > 1;
        seg.style.left = Math.min(x, x1) + '%';
        seg.style.width = Math.abs(x - x1) + '%';
        seg.classList.toggle('depasse', depasse);
        point.style.left = x + '%';
        point.classList.toggle('depasse', depasse);
        lignes[c.cle].valeur.textContent = r < 1e-3 ? '< 0,001' : nb(r, r < 0.1 ? 3 : r < 10 ? 2 : 1);
      }
      const piecesLimite = 365 * etat.simultanees / joursLimite;
      $('#sortie-pieces').textContent = nb(etat.pieces);
      $('#sortie-simultanees').textContent = etat.simultanees === 1 ? '1 (hypothèse de l’article)' : String(etat.simultanees);
      const j = nb(jours, jours < 10 ? 1 : 0);
      $('#verdict-aesa').replaceChildren(`Chaque pièce sert ${j} jours par an (α = ${j}/365). `, pire.r > 1
        ? h('span', {}, `${pire.nom} : `, h('strong', { texte: `${nb(pire.r, 1)} fois la limite` }),
          `. Il faudrait au plus ${nb(piecesLimite, 1)} pièces portées.`)
        : h('span', {}, h('strong', { texte: 'Toutes les catégories restent sous la limite.' })));
      const nLimite = Math.max(1, Math.round(piecesLimite));
      penderie.maj({ portees: etat.pieces, dormantes: 0, colorier: i => (i < nLimite ? 'var(--garance)' : 'var(--dort)') });
      $('#penderie-aesa').setAttribute('aria-label', `${Math.round(etat.pieces)} pièces portées, dont ${nb(piecesLimite, 1)} compatibles avec la limite.`);
      $('#legende-penderie-aesa').textContent = `En rouge : les ${nb(piecesLimite, 1)} pièces qui tiendraient dans la limite ; en gris : le reste des ${nb(etat.pieces)} pièces portées.`;
      remplissageCurseur(curseurPieces);
      remplissageCurseur(curseurSimult);
    }

    const departs = [...D.scenarios, { scenario: 'population', nom: 'Ensemble', portees: pop.portees }];
    const portees = sc => dixieme(sc.portees);
    const choixScenario = segments($('#choix-scenario-aesa'), departs.map(sc => [sc.scenario, sc.nom]), 'population', cle => {
      etat.pieces = portees(departs.find(sc => sc.scenario === cle));
      curseurPieces.value = etat.pieces;
      calculer();
    });
    segments($('#choix-production'), A.productions.map(pr => [pr.cle, pr.nom]), etat.production, cle => { etat.production = cle; calculer(); });
    curseurPieces.value = etat.pieces;
    curseurSimult.value = etat.simultanees;
    curseurPieces.addEventListener('input', () => {
      etat.pieces = Number(curseurPieces.value);
      const proche = departs.find(sc => portees(sc) === etat.pieces);
      choixScenario.choisir(proche ? proche.scenario : null);
      calculer();
    });
    curseurSimult.addEventListener('input', () => { etat.simultanees = Number(curseurSimult.value); calculer(); });
    calculer();
  }

  /* ----------------------------------------------------------- et vous ? */
  function etVous(D, COULEURS, pop, climat) {
    const champs = ['achats', 'garde-robe', 'budget', 'occasion'].map(n => [n, $('#vous-' + n), $(`#vous-${n}-sortie`)]);
    let fastFashion = false, frequence = 3;
    const penderie = creerPenderie($('#penderie-vous'), { capacite: 160, hauteur: 200, graine: 99 });
    const partPortee = pop.portees / pop.garde_robe;
    const ind = cle => D.indicateurs.find(i => i.cle === cle);
    // Échelles : écart P10–P90 / 2,56, soit l'équivalent d'un écart-type pour une loi normale.
    const echelle = cle => (ind(cle).p90 - ind(cle).p10) / 2.56;
    const ECH = { flux: echelle('Q25_RT'), garde_robe: echelle('STOCK_COMP'), budget: (Math.log1p(ind('Q24R').p90) - Math.log1p(ind('Q24R').p10)) / 2.56, occasion: 40 };
    const heros = $('#vous-resultat');

    function rang(achats) {
      let dessous = 0;
      for (const c of D.distribution) {
        const fin = c.fin ?? c.debut + 2;
        if (achats >= fin) dessous += c.pct;
        else { if (achats > c.debut) dessous += c.pct * (achats - c.debut) / (fin - c.debut); break; }
      }
      return borne(dessous, 0, 100);
    }

    function calculer() {
      const [achats, gr, budget, occasion] = champs.map(([, c]) => Number(c.value));
      champs.forEach(([nom, c, sortie]) => {
        sortie.textContent = nom === 'budget' ? euros(Number(c.value)) : nom === 'occasion' ? pct(Number(c.value), 0) : nb(Number(c.value), 0);
        remplissageCurseur(c);
      });
      let meilleur = null;
      for (const p of D.profils) {
        const d = 1.2 * ((achats - p.flux_moyenne) / ECH.flux) ** 2
          + 0.8 * ((gr - p.garde_robe) / ECH.garde_robe) ** 2
          + ((Math.log1p(budget) - Math.log1p(p.budget_mediane)) / ECH.budget) ** 2
          + ((occasion - p.pct_occasion) / ECH.occasion) ** 2
          + 1.5 * ((fastFashion ? 1 : 0) - p.pct_uff / 100) ** 2
          + 2 * (1 - p.frequences[frequence] / 100) ** 2;
        if (!meilleur || d < meilleur.d) meilleur = { p, d };
      }
      const p = meilleur.p;
      heros.style.setProperty('--c', COULEURS[p.id]);
      $('#vue-vous').style.setProperty('--teinte', COULEURS[p.id]);
      heros.style.setProperty('--eclat', eclat(COULEURS[p.id]));
      $('#vous-profil').textContent = p.profil;
      $('#vous-explication').textContent = `${p.traits} Ce profil achète en moyenne ${nb(p.flux_moyenne)} pièces par an et en possède ${nb(p.garde_robe, 0)}.`;
      $('#vous-rang').textContent = `${pct(rang(achats), 0)} des Français`;
      const portees = gr * partPortee;
      $('#vous-ratio').textContent = `R ≈ ${nb(climat * portees / 365, 1)}`;
      $('#vous-portees').textContent = nb(portees, 0);
      penderie.maj({ portees: Math.min(160, portees), dormantes: Math.max(0, Math.min(160, gr) - Math.round(Math.min(160, portees))), colorier: (i, st) => (st === 'portee' ? '#fff' : null) });
      legendePenderie($('#penderie-vous-legende'), [['#fff', `${nb(portees, 0)} portées couramment (estimation)`], ['var(--dort-carte)', `${nb(gr - portees, 0)} autres`]]);
      $('#penderie-vous').setAttribute('aria-label', `Votre penderie : environ ${nb(portees, 0)} pièces portées sur ${nb(gr, 0)}.`);
    }
    champs.forEach(([, c]) => c.addEventListener('input', calculer));
    segments($('#vous-fast-fashion'), [[false, 'Non'], [true, 'Oui']], false, v => { fastFashion = v; calculer(); });
    segments($('#vous-frequence'), D.frequences.map((nom, i) => [i, nom]), frequence, v => { frequence = v; calculer(); });
    calculer();
  }

  /* --------------------------------------------------------------- méthode */
  function methode(D) {
    $('#lexique').replaceChildren(...Object.values(LEXIQUE).map(([nom, sens]) => h('div', {}, h('dt', { texte: nom }), h('dd', { texte: sens }))));
    const T = D.tache1;
    const total = T.tri.reduce((a, t) => a + t.nombre, 0);
    $('#tri-variables').replaceChildren(...T.tri.map(t => {
      const classes = [t.texte_sombre ? 'texte-sombre' : '', t.nombre / total < 0.15 ? 'etroit' : ''].join(' ').trim();
      const bloc = h('div', { tabindex: '0', vars: { '--part': t.nombre, '--c': t.couleur }, classe: classes || null },
        h('b', { texte: nb(t.nombre, 0) }), h('small', { texte: t.nom }));
      infobulle(bloc, () => [`${t.code} : ${t.nom} (${nb(t.nombre, 0)})`, t.detail]);
      return bloc;
    }));
    tableau($('#table-tri'), ['Priorité', 'Rôle', 'Variables', 'Part', 'Détail'], T.tri.map(t => [t.code, t.nom, t.nombre, pct(t.nombre / total * 100), t.detail]));

    const NOMS = { ok: 'Conforme', vigilance: 'Vigilance', anomalie: 'Anomalie corrigée' };
    const COUL = { ok: 'var(--ok)', vigilance: 'var(--vigilance)', anomalie: 'var(--anomalie)' };
    const compte = st => T.controles.filter(c => c.statut === st).length;
    $('#legende-controles').replaceChildren(...['ok', 'vigilance', 'anomalie'].map(st =>
      h('span', { classe: 'statut', vars: { color: COUL[st] } }, ico(st), h('span', { classe: 'texte-encre', texte: `${NOMS[st]} : ${compte(st)}` }))));
    const detail = $('#controle-detail');
    const boutons = T.controles.map(c => h('button', {
      type: 'button', classe: 'controle ' + c.statut, vars: { '--c': COUL[c.statut] }, 'aria-pressed': 'false',
      'aria-label': `Contrôle ${c.numero} : ${c.controle} (${NOMS[c.statut]})`, texte: String(c.numero), onclick: () => montrer(c),
    }));
    function montrer(c) {
      boutons.forEach((b, i) => b.setAttribute('aria-pressed', String(T.controles[i] === c)));
      detail.replaceChildren(
        h('span', { classe: 'statut', vars: { color: COUL[c.statut] } }, ico(c.statut), `${NOMS[c.statut]}, famille « ${c.famille} »`),
        h('b', { texte: `${c.numero}. ${c.controle}` }),
        h('span', { texte: `Résultat : ${c.resultat}.` }),
        c.action && c.action !== '—' ? h('span', { classe: 'controle-action', texte: `Suite donnée : ${c.action.charAt(0).toLowerCase() + c.action.slice(1)}.` }) : null);
    }
    $('#controles').replaceChildren(...boutons);
    montrer(T.controles[0]);

    const lim = 5;
    const pos = v => (borne(v, -lim, lim) + lim) / (2 * lim) * 100;
    const fmtUnite = (v, u) => (u === '%' ? pct(v * 100) : u === '€' ? euros(v) : nb(v, 2) + ' ' + u);
    const lignes = T.references.map(r => {
      const piste = h('div', { classe: 'barre-piste' },
        h('i', { classe: 'ecart-zone', vars: { '--de': pos(-2.5) + '%', '--l': (pos(2.5) - pos(-2.5)) + '%' } }),
        h('i', { classe: 'ecart-zero', vars: { '--x': '50%' } }),
        h('b', { classe: 'ecart-point', vars: { '--x': pos(r.ecart_pct) + '%' } }),
        h('span', { classe: 'ecart-val', vars: { '--x': pos(r.ecart_pct) + '%' }, texte: signe(r.ecart_pct) + ESP + '%' }));
      infobulle(piste, () => [r.indicateur, `Rapport : ${fmtUnite(r.rapport, r.unite)} (${r.page}) ; base : ${fmtUnite(r.base, r.unite)}`]);
      return h('div', { classe: 'barre-ligne' }, h('div', { classe: 'barre-nom', texte: r.indicateur }), piste);
    });
    const axe = h('div', { classe: 'barre-ligne axe-ligne', 'aria-hidden': 'true' }, h('div'),
      h('div', { classe: 'axe-graduations' }, [-5, -2.5, 0, 2.5, 5].map(v => h('span', { vars: { '--x': pos(v) + '%' }, texte: signe(v) + ESP + '%' }))));
    $('#graphique-references').replaceChildren(...lignes, axe);
    tableau($('#table-references'), ['Indicateur', 'Rapport', 'Page', 'Base recalculée', 'Écart relatif'],
      T.references.map(r => [r.indicateur, fmtUnite(r.rapport, r.unite), r.page, fmtUnite(r.base, r.unite), signe(r.ecart_pct) + ESP + '%']));
  }

  /* ------------------------------------------- mode présentation et export PDF */
  // Présentation : une carte à la fois, agrandie pour remplir l'écran. Flèches (ou télécommande) pour avancer ;
  // après la dernière carte d'une page, on passe à la page suivante. Échap pour sortir.
  function presentation() {
    const regie = $('#regie'), texte = $('#regie-texte');
    let active = false, scenes = [], etape = 0, arrivee = 'debut', pleinEcran = false, minuterie = 0;
    const section = () => $$('.vue').find(v => !v.hidden);

    // Une scène = les éléments montrés ensemble : le titre et « À retenir », puis chaque carte.
    // Les petites tuiles voisines, et les cartes marquées data-avec, restent avec la précédente.
    function decouper(vue) {
      const liste = [[$('.vue-tete', vue), $('.a-retenir', vue)]];
      const choix = $('.choix-profils', vue), bento = $(':scope > .bento', vue);
      let precedente = null;
      for (const el of bento.children) {
        for (const carte of el.classList.contains('pile') ? el.children : [el]) {
          const parents = el === carte ? [bento] : [bento, el];
          const tuiles = precedente && precedente.classList.contains('tuile') && carte.classList.contains('tuile');
          if (tuiles || 'avec' in carte.dataset) liste[liste.length - 1].push(carte);
          else liste.push([...parents, carte, ...(choix && 'choix' in carte.dataset ? [choix] : [])]);
          precedente = carte;
        }
      }
      return liste;
    }

    // Le plus grand zoom qui tient dans l'écran. Les graphiques se redessinent ensuite à leur nouvelle largeur :
    // on vérifie plusieurs fois et on ne fait plus que réduire, pour que l'image se stabilise.
    const tient = vue => vue.getBoundingClientRect().height <= innerHeight - 104 && vue.scrollWidth <= vue.clientWidth + 1 &&
      document.documentElement.scrollWidth <= innerWidth + 1 &&
      $$('.scene .tableau-defile', vue).every(t => t.scrollWidth <= t.clientWidth + 2);
    function ajuster() {
      const vue = section();
      if (!active || !vue) return;
      let z = 2.2;
      const poser = () => { vue.style.zoom = z.toFixed(2); };
      for (poser(); z > .8 && !tient(vue); poser()) z -= .05;
      let essais = 12;
      const verifier = () => {
        if (!active || !essais--) return;
        if (z > .8 && !tient(vue)) { z -= .05; poser(); }
        minuterie = setTimeout(verifier, 60);
      };
      clearTimeout(minuterie);
      minuterie = setTimeout(verifier, 60);
    }
    function montrer() {
      const vue = section();
      $$('.scene').forEach(el => el.classList.remove('scene', 'seule'));
      const scene = scenes[etape];
      scene.forEach(el => el.classList.add('scene'));
      const cartes = scene.filter(el => el.classList.contains('carte'));
      if (cartes.length === 1) cartes[0].classList.add('seule');
      vue.classList.toggle('ouverture-page', etape === 0);
      texte.textContent = `${TITRES[vue.dataset.vue]}${ESP}: ${etape + 1} / ${scenes.length}`;
      masquerBulle();
      window.scrollTo(0, 0);
      ajuster();
    }
    function preparer(cible) {
      scenes = decouper(section());
      const visee = cible ? scenes.findIndex(sc => sc.includes(cible.closest('.carte'))) : -1;
      etape = visee > 0 ? visee : arrivee === 'fin' ? scenes.length - 1 : 0;
      arrivee = 'debut';
      montrer();
    }
    function avancer(sens) {
      if (scenes[etape + sens]) { etape += sens; return montrer(); }
      const suivante = VUES[VUES.indexOf(section().dataset.vue) + sens];
      if (!suivante) return;
      arrivee = sens > 0 ? 'debut' : 'fin';
      location.hash = suivante;
    }
    function demarrer() {
      if (active) return;
      active = true;
      racine.dataset.presentation = '';
      regie.hidden = false;
      preparer();
      // Plein écran si le navigateur l'accepte ; sinon la présentation reste dans la fenêtre.
      if (racine.requestFullscreen) racine.requestFullscreen().then(() => { pleinEcran = true; }, () => {});
    }
    function quitter() {
      if (!active) return;
      active = false;
      delete racine.dataset.presentation;
      regie.hidden = true;
      clearTimeout(minuterie);
      $$('.scene').forEach(el => el.classList.remove('scene', 'seule'));
      $$('.vue').forEach(v => { v.style.zoom = ''; v.classList.remove('ouverture-page'); });
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      pleinEcran = false;
      window.scrollTo(0, 0);
    }

    document.addEventListener('vue-affichee', e => {
      $$('.vue').forEach(v => { v.style.zoom = ''; });
      if (active) preparer(e.detail);
    });
    document.addEventListener('fullscreenchange', () => { if (active && pleinEcran && !document.fullscreenElement) quitter(); });
    addEventListener('resize', ajuster);
    document.addEventListener('click', () => { if (active) { clearTimeout(minuterie); minuterie = setTimeout(ajuster, 120); } });   // un choix peut changer la hauteur
    $('#bouton-presentation').addEventListener('click', demarrer);
    $('#regie-quitter').addEventListener('click', quitter);
    $('#regie-avant').addEventListener('click', () => avancer(-1));
    $('#regie-apres').addEventListener('click', () => avancer(1));
    document.addEventListener('keydown', e => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const champ = e.target.closest?.('input, select, textarea');
      if (!active) { if (!champ && e.key.toLowerCase() === 'p') demarrer(); return; }
      const sens = { PageDown: 1, PageUp: -1, ...(champ ? {} : { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }) }[e.key];
      if (sens) { e.preventDefault(); avancer(sens); } else if (e.key === 'Escape') quitter();
    });

    // Export : la page affichée, en thème clair, par l'impression du navigateur (« Enregistrer au format PDF »).
    let themeAvant;
    $('#bouton-pdf').addEventListener('click', () => { quitter(); window.print(); });
    addEventListener('beforeprint', () => { themeAvant = racine.dataset.theme; racine.dataset.theme = 'light'; });
    addEventListener('afterprint', () => { if (themeAvant) racine.dataset.theme = themeAvant; else delete racine.dataset.theme; });
  }

  /* ================================================================= SAS */
  const b64 = texte => Uint8Array.from(atob(texte.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const versB64 = octets => btoa(String.fromCharCode(...new Uint8Array(octets)));

  async function deriverCle(motDePasse, coffre) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(motDePasse.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(coffre.sel), iterations: coffre.iterations, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
  }
  async function ouvrirCoffre(cle, coffre) {
    const clair = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(coffre.iv) }, cle, b64(coffre.chiffre));
    const flux = new Blob([clair]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(flux).text());
  }
  const importerCle = brute => crypto.subtle.importKey('raw', b64(brute), 'AES-GCM', true, ['decrypt']);

  async function afficherContenu(paquet, cle = null) {
    if (cle) {
      try { sessionStorage.setItem(CLE_SESSION, versB64(await crypto.subtle.exportKey('raw', cle))); } catch (e) { /* session non mémorisée */ }
    }
    const ouvrir = () => {
      const contenu = $('#contenu');
      contenu.innerHTML = paquet.html;
      $('#sas').remove();
      contenu.hidden = false;
      demarrer(paquet.donnees);
    };
    if (!document.startViewTransition || mouvementReduit()) return ouvrir();
    // Le seul moment mis en scène du site : l'écran verrouillé se dissout et le tableau de bord apparaît.
    racine.dataset.ouverture = '';
    transitionVue(ouvrir, () => { delete racine.dataset.ouverture; });
  }

  async function initialiserSas() {
    const coffre = JSON.parse($('#coffre').textContent);
    creerPenderie($('#sas-penderie'), { capacite: 12, hauteur: 64, graine: 12 }).maj({ portees: 7, dormantes: 4 });

    const formulaire = $('#sas-formulaire'), champ = $('#mot-de-passe'), bouton = $('#sas-bouton'), message = $('#sas-message');
    if (!window.crypto || !crypto.subtle || !window.DecompressionStream) {
      message.textContent = 'Ce navigateur est trop ancien pour déchiffrer le site. Ouvrez-le avec une version récente de Chrome, Edge, Firefox ou Safari.';
      bouton.disabled = true;
      return;
    }

    // 1. Lien direct : la clé est dans l'ancre (#cle=…), jamais envoyée au serveur.
    const ancre = location.hash.match(/^#cle=([A-Za-z0-9_-]+)/);
    let brute = ancre ? ancre[1] : null;
    if (ancre) history.replaceState(null, '', location.pathname + location.search);
    // 2. Clé gardée pour la durée de l'onglet.
    if (!brute) { try { brute = sessionStorage.getItem(CLE_SESSION); } catch (e) { brute = null; } }
    if (brute) {
      try {
        const cle = await importerCle(brute);
        return afficherContenu(await ouvrirCoffre(cle, coffre), cle);
      } catch (e) {
        try { sessionStorage.removeItem(CLE_SESSION); } catch (_) { /* rien */ }
        if (ancre) message.textContent = 'Le lien direct ne correspond pas à cette version du site. Saisissez le mot de passe.';
      }
    }

    let echecs = 0;
    if (matchMedia('(pointer: fine)').matches) champ.focus({ preventScroll: true });
    formulaire.addEventListener('submit', async e => {
      e.preventDefault();
      if (!champ.value) return;
      bouton.disabled = true;
      message.className = 'sas-message attente';
      message.textContent = 'Déchiffrement…';
      try {
        const cle = await deriverCle(champ.value, coffre);
        const paquet = await ouvrirCoffre(cle, coffre);
        await afficherContenu(paquet, cle);
      } catch (err) {
        echecs += 1;
        // Un délai qui grandit à chaque échec ralentit les essais au hasard.
        await new Promise(r => setTimeout(r, Math.min(4000, 300 * 2 ** (echecs - 1))));
        message.className = 'sas-message';
        message.textContent = 'Mot de passe incorrect. Vérifiez les majuscules et réessayez.';
        bouton.disabled = false;
        champ.select();
        secouerCarte();
      }
    });
  }

  function secouerCarte() {
    const carte = $('#sas-carte');
    carte.classList.remove('secoue');
    void carte.offsetWidth;
    carte.classList.add('secoue');
  }

  /* ========================================================= CONNEXION (version « app ») */
  // Accès général : un compte partagé dont le mot de passe est donné à tous (ou caché dans le lien #acces=…).
  // « Connexion administrateur » affiche le champ e-mail pour le compte personnel de Felipe.
  const MESSAGES = {
    connexion: 'Connexion…',
    motDePasseVide: 'Saisissez le mot de passe.',
    incomplet: 'Saisissez votre adresse e-mail et votre mot de passe.',
    incorrect: 'Adresse e-mail ou mot de passe incorrect.',
    tentatives: 'Trop de tentatives. Patientez une minute puis réessayez.',
    sansAcces: 'Accès refusé : le mot de passe a peut-être changé. Demandez le nouveau à Felipe.',
    lienPerime: "Ce lien d'accès n'est plus valable. Saisissez le mot de passe.",
    reseau: 'Connexion impossible. Vérifiez votre connexion internet puis réessayez.',
  };

  async function initialiserConnexion() {
    const config = JSON.parse($('#config-supabase').textContent);
    creerPenderie($('#sas-penderie'), { capacite: 12, hauteur: 64, graine: 12 }).maj({ portees: 7, dormantes: 4 });
    const formulaire = $('#sas-formulaire'), adresse = $('#adresse'), champ = $('#mot-de-passe');
    const bouton = $('#sas-bouton'), message = $('#sas-message'), groupeAdresse = $('#groupe-adresse');
    const boutonAdmin = $('#mode-admin');
    const dire = (texte, attente = false) => {
      message.className = 'sas-message' + (attente ? ' attente' : '');
      message.textContent = texte;
    };
    if (!window.supabase) {
      dire(window.fetch
        ? "Le site n'a pas fini de se charger. Rechargez la page."
        : 'Ce navigateur est trop ancien. Ouvrez le site avec une version récente de Chrome, Edge, Firefox ou Safari.');
      bouton.disabled = true;
      return;
    }
    clientSupabase = window.supabase.createClient(config.url, config.cle, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: CLE_STOCKAGE },
    });

    // « ok » : tableau de bord affiché ; « sansAcces » : compte sans invitation ; « session » : session refusée.
    // Une panne réseau ou un projet Supabase en pause lève une erreur.
    async function charger() {
      const { data, error, status } = await clientSupabase.from('contenu')
        .select('html,donnees').order('version', { ascending: false }).limit(1);
      if (error) {
        if (status === 401 || status === 403) {
          await clientSupabase.auth.signOut({ scope: 'local' }).catch(() => {});
          return 'session';
        }
        throw error;
      }
      if (!data.length) {
        await clientSupabase.auth.signOut({ scope: 'local' }).catch(() => {});
        return 'sansAcces';
      }
      await afficherContenu(data[0]);
      return 'ok';
    }

    // Renvoie « ok », « incorrect », « tentatives », « sansAcces » ou « reseau ».
    async function entrer(email, motDePasse) {
      try {
        const { error } = await clientSupabase.auth.signInWithPassword({ email, password: motDePasse });
        if (!error) {
          const resultat = await charger();
          return resultat === 'session' ? 'reseau' : resultat;
        }
        if (error.status === 400) return 'incorrect';
        if (error.status === 429) return 'tentatives';
        return 'reseau';  // 0, 5xx, projet en pause ou en cours de reprise
      } catch (e) {
        return 'reseau';
      }
    }

    // Mode « administrateur » : le champ e-mail apparaît ; sinon il contient le compte partagé (caché).
    let modeAdmin = false;
    boutonAdmin.addEventListener('click', () => {
      modeAdmin = !modeAdmin;
      groupeAdresse.hidden = !modeAdmin;
      adresse.value = modeAdmin ? '' : COMPTE_GENERAL;
      boutonAdmin.textContent = modeAdmin ? 'Accès général' : 'Connexion administrateur';
      dire('');
      (modeAdmin ? adresse : champ).focus();
    });

    // 1. Lien direct (#acces=…) : on retire tout de suite le mot de passe de la barre d'adresse.
    const ancre = location.hash.match(/^#acces=(.+)$/);
    if (ancre) {
      history.replaceState(null, '', location.pathname + location.search);
      let motDePasse = '';
      try { motDePasse = decodeURIComponent(ancre[1]); } catch (e) { motDePasse = ''; }
      dire(MESSAGES.connexion, true);
      const resultat = await entrer(COMPTE_GENERAL, motDePasse);
      if (resultat === 'ok') return;
      dire(resultat === 'reseau' || resultat === 'tentatives' ? MESSAGES[resultat] : MESSAGES.lienPerime);
    } else {
      // 2. Session déjà ouverte sur cet appareil : on entre directement.
      let session = null;
      try { session = (await clientSupabase.auth.getSession()).data.session; } catch (e) { session = null; }
      if (session) {
        dire(MESSAGES.connexion, true);
        try {
          const resultat = await charger();
          if (resultat === 'ok') return;
          dire(resultat === 'sansAcces' ? MESSAGES.sansAcces : '');
        } catch (e) {
          dire(MESSAGES.reseau);
        }
      }
    }

    // 3. Formulaire.
    let echecs = 0;
    if (matchMedia('(pointer: fine)').matches) champ.focus({ preventScroll: true });
    formulaire.addEventListener('submit', async e => {
      e.preventDefault();
      if (!champ.value || (modeAdmin && !adresse.value.trim())) {
        return dire(modeAdmin ? MESSAGES.incomplet : MESSAGES.motDePasseVide);
      }
      bouton.disabled = true;
      dire(MESSAGES.connexion, true);
      const resultat = await entrer(modeAdmin ? adresse.value.trim() : COMPTE_GENERAL, champ.value);
      if (resultat === 'ok') return;
      if (resultat === 'incorrect') {
        echecs += 1;
        // Un délai qui grandit à chaque échec ralentit les essais au hasard.
        await new Promise(r => setTimeout(r, Math.min(4000, 300 * 2 ** (echecs - 1))));
        champ.select();
        secouerCarte();
      }
      dire(MESSAGES[resultat] || MESSAGES.reseau);
      bouton.disabled = false;
    });
  }

  const lancer = () => ($('#coffre') ? initialiserSas() : initialiserConnexion());
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', lancer);
  else lancer();
})();
