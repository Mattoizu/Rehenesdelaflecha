const STORAGE_KEY = "ciudadela-sombria-jugadores-v2";
// v2: identities without level text, dynamic level badge

// ── Firebase ──────────────────────────────────────────────────────────────────
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getFirestore, doc, getDoc, setDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyC2lZbjRyP708Tez5XKv7qRI8dRMnGBalY",
  authDomain: "la-flecha-perdida.firebaseapp.com",
  projectId: "la-flecha-perdida",
  storageBucket: "la-flecha-perdida.firebasestorage.app",
  messagingSenderId: "607151809552",
  appId: "1:607151809552:web:806b1b18afe81e8e7f5695"
};

const firebaseApp = initializeApp(firebaseConfig);
const db = getFirestore(firebaseApp);
const auth = getAuth(firebaseApp);
const DM_EMAIL = "matias.patapia@hotmail.com";
const STATE_DOC = doc(db, "campana", "estado");
// ── Tiendas ────────────────────────────────────────────────────────
const ITEM_COIN_OVERRIDE = {
  "cerveza-garon": "pc",
  "vino-barato": "pp",
  "comida-pobre": "pp",
  "comida-comun": "pp",
  "habitacion-comun": "pp",
  "habitacion-decente": "po",
};

// Conversion rates relative to PC (copper): 1 PO = 100 PC, 1 PP = 10 PC, 1 PE = 50 PC, 1 PPT = 1000 PC
const COIN_VALUE_IN_PC = { pc: 1, pp: 10, pe: 50, po: 100, ppt: 1000 };
// Practical change-making order: skip electrum (pe) since it's rarely used for change
const CHANGE_ORDER = ["pc", "pp", "po", "ppt"];
const COIN_ORDER = ["pc", "pp", "pe", "po", "ppt"]; // ascending value, includes pe for wealth calc

// Attempt to pay `totalCostInTargetCoin` (in the shop's listed coin) using the character's currency.
// Prefers exact denomination first; if insufficient, borrows one coin from the next higher
// practical denomination (skipping electrum) and gives change in the next lower practical coin.
function attemptSmartPayment(currency, totalCostInTargetCoin, targetCoin) {
  const amountPC = totalCostInTargetCoin * COIN_VALUE_IN_PC[targetCoin];
  const totalWealthPC = COIN_ORDER.reduce((sum, c) => sum + (currency[c] || 0) * COIN_VALUE_IN_PC[c], 0);
  if (totalWealthPC < amountPC) return null; // can't afford

  const newCurrency = { ...currency };

  // First try exact coin
  const exactHave = newCurrency[targetCoin] || 0;
  if (exactHave >= totalCostInTargetCoin) {
    newCurrency[targetCoin] = exactHave - totalCostInTargetCoin;
    return newCurrency;
  }

  let remaining = amountPC - exactHave * COIN_VALUE_IN_PC[targetCoin];
  newCurrency[targetCoin] = 0;

  const targetIdx = CHANGE_ORDER.indexOf(targetCoin);
  for (let i = targetIdx + 1; i < CHANGE_ORDER.length && remaining > 0; i++) {
    const higherCoin = CHANGE_ORDER[i];
    const higherValue = COIN_VALUE_IN_PC[higherCoin];
    while ((newCurrency[higherCoin] || 0) > 0 && remaining > 0) {
      newCurrency[higherCoin] -= 1;
      remaining -= higherValue;
      if (remaining < 0) {
        const changeOwed = -remaining;
        const lowerCoin = CHANGE_ORDER[i - 1];
        const lowerValue = COIN_VALUE_IN_PC[lowerCoin];
        const changeInLower = Math.floor(changeOwed / lowerValue);
        const changeRemainderPC = changeOwed % lowerValue;
        newCurrency[lowerCoin] = (newCurrency[lowerCoin] || 0) + changeInLower;
        if (changeRemainderPC > 0) newCurrency.pc = (newCurrency.pc || 0) + changeRemainderPC;
        remaining = 0;
      }
    }
  }
  return remaining <= 0 ? newCurrency : null;
}

function defaultCoinFor(price, itemId) {
  if (itemId && ITEM_COIN_OVERRIDE[itemId]) return ITEM_COIN_OVERRIDE[itemId];
  if (price <= 1) return "pc";
  if (price < 10) return "pp";
  return "po";
}

const SHOP_TYPES = {
  herrero: {
    name: "Herrero",
    // Stock realista de pueblo pequeño: pocas armas básicas, sin objetos magicos
    defaultItems: [
      ["espada-corta", 2], ["daga", 4], ["hacha-mano", 2], ["lanza", 2],
      ["arco-corto", 1], ["armadura-cuero", 1], ["escudo", 1],
    ],
  },
  boticario: {
    name: "Boticario",
    // Casi nada de pociones - un pueblo pequeño no tiene boticario surtido
    defaultItems: [
      ["pocion-curacion", 1], ["antitoxina", 1], ["aceite", 3], ["vela", 5],
    ],
  },
  tienda_general: {
    name: "Tienda General",
    // Lo mas surtido - objetos cotidianos y baratos
    defaultItems: [
      ["antorcha", 10], ["racion-viaje", 10], ["cuerda-canamo", 3], ["mochila", 2],
      ["saco", 3], ["navaja", 2], ["yesca", 4], ["clavos-hierro", 5], ["candado", 1],
    ],
  },
  mercader_magico: {
    name: "Mercader Mágico",
    // No deberia existir en pueblos pequeños - dejar vacio o casi
    defaultItems: [
      ["pergamino-conjuro", 1],
    ],
  },
  establos: {
    name: "Establos",
    defaultItems: [
      ["poni", 1], ["mula", 1], ["silla-montar", 1],
    ],
  },
  taberna: {
    name: "Taberna",
    // El Old Boar Inn de Garon - sencillo pero con lo basico cubierto
    defaultItems: [
      ["cerveza-garon", 99], ["vino-barato", 20], ["comida-pobre", 20],
      ["comida-comun", 10], ["habitacion-comun", 10], ["habitacion-decente", 4],
      ["racion-viaje", 6],
    ],
  },
};

// Shop state in Firestore: { openShops: ["herrero", "boticario"], shopStock: { "herrero": { "espada-larga": {qty: 5, price: 15} } } }
const SHOP_DOC = doc(db, "campana", "tienda");

async function loadShopState() {
  try {
    const snap = await getDoc(SHOP_DOC);
    return snap.exists() ? snap.data() : { openShops: [], shopStock: {} };
  } catch(e) { return { openShops: [], shopStock: {} }; }
}

async function saveShopState(shopState) {
  try {
    await setDoc(SHOP_DOC, shopState);
  } catch(e) { console.warn("Shop save failed:", e); }
}

let shopState = { openShops: [], shopStock: {} };

// Subscribe to shop changes in real time
function subscribeToShopChanges() {
  onSnapshot(SHOP_DOC, (snap) => {
    if (!snap.exists()) return;
    shopState = snap.data();
    renderShopIndicator();
    if (document.querySelector("#shop-panel")?.closest(".inv-panel.active")) {
      renderShopPanel();
    }
  });
}


let firestoreReady = false;
let saveTimeout = null;
window._clientId = Math.random().toString(36).slice(2);
window._isDM = false;

async function saveState() {
  if (activeCampaignId !== "main") { saveLocalCampaignState(); return; }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  localStorage.setItem(STORAGE_KEY + "-ts", String(Date.now()));
  // Never write to Firestore before we've confirmed we have the latest cloud data —
  // otherwise a stale localStorage snapshot could overwrite someone else's recent changes.
  if (!window._firestoreLoaded) {
    console.warn("Save deferred: waiting for initial Firestore sync.");
    const waitForLoad = setInterval(() => {
      if (window._firestoreLoaded) {
        clearInterval(waitForLoad);
        saveState();
      }
    }, 300);
    return;
  }
  pauseSync();
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(async () => {
    try {
      // Strip heavy fields (images) before saving to Firestore
      const stateForCloud = {
        ...state,
        characters: state.characters.map(ch => {
          const { sheetImage, sheetImageType, photos, ...rest } = ch;
          // pendingTrades must go to cloud so other devices see them
          return rest;
        })
      };
      const ts = Date.now();
      await setDoc(STATE_DOC, {
        data: JSON.stringify(stateForCloud),
        updatedAt: ts,
        clientId: window._clientId
      });
      window._lastAppliedTs = ts;
      console.log("Saved at", ts);
    } catch (e) {
      console.warn("Firestore save failed:", e);
    } finally {
      setTimeout(() => resumeSync(), 1500);
    }
  }, 150);
}

async function loadStateFromFirestore() {
  try {
    const snap = await getDoc(STATE_DOC);
    if (snap.exists()) {
      return JSON.parse(snap.data().data);
    }
  } catch (e) {
    console.warn("Firestore load failed, using localStorage:", e);
  }
  return null;
}

let _unsubscribeSnapshot = null;

function pauseSync() {
  if (_unsubscribeSnapshot) { _unsubscribeSnapshot(); _unsubscribeSnapshot = null; }
}

function resumeSync() {
  if (!_unsubscribeSnapshot) subscribeToChanges();
}

function subscribeToChanges() {
  _unsubscribeSnapshot = onSnapshot(STATE_DOC, (snap) => {
    if (!snap.exists() || !firestoreReady) return;
    // Skip local echoes of our own writes
    if (snap.metadata.hasPendingWrites) return;
    const snapData = snap.data();
    // Ignore snapshots written by this same client (avoid self-echo)
    if (snapData.clientId === window._clientId) return;
    // Always trust the server: if this snapshot is newer than what we last applied, apply it.
    // If it's older or equal, ignore it (prevents stale data from overwriting newer local changes).
    const incomingTs = snapData.updatedAt || 0;
    if (incomingTs <= (window._lastAppliedTs || 0)) return;
    window._lastAppliedTs = incomingTs;
    try {
      const remote = JSON.parse(snapData.data);
      if (!remote) return;

      const merged = mergeRemoteState(remote);
      state.activity = merged.activity;
      state.characters.forEach((ch) => {
        const remote_ch = merged.characters.find((r) => r.id === ch.id);
        if (remote_ch) {
          ch.stats = { ...ch.stats, ...remote_ch.stats };
          ch.attributes = { ...ch.attributes, ...remote_ch.attributes };
          ch.inventory = remote_ch.inventory || ch.inventory;
          ch.equipped = remote_ch.equipped || ch.equipped;
          ch.currency = remote_ch.currency || ch.currency;
          ch.condition = remote_ch.condition || ch.condition;
          ch.resourceUses = remote_ch.resourceUses || {};
          // Merge pendingTrades - always take remote (DM sends trades from another device)
          // Filter out trades the user already rejected
          const rejected = ch.rejectedTradeIds || [];
          ch.pendingTrades = (remote_ch.pendingTrades ?? ch.pendingTrades ?? [])
            .filter(t => !rejected.includes(t.id));
          ch.rejectedTradeIds = ch.rejectedTradeIds ?? [];
          // Never overwrite local-only fields from remote (images stay local)
          ch.spellState = remote_ch.spellState ?? ch.spellState;
        }
      });
      if (activeCharacterId) {
        renderCharacter();
        // Check for new pending trades specifically
        const currentChar = state.characters.find(c => c.id === activeCharacterId);
        if (currentChar?.pendingTrades?.length) {
          document.querySelector("#trade-notification")?.remove();
          renderPendingTrades();
        } else {
          document.querySelector("#trade-notification")?.remove();
        }
      } else renderHome();
    } catch(e) { console.warn("onSnapshot error:", e); }
  });
}

function mergeRemoteState(saved) {
  if (!saved?.characters) return { characters: clone(initialCharacters), activity: {} };
  const characters = initialCharacters.map((initial) => {
    const stored = saved.characters.find((item) => item.id === initial.id);
    if (!stored) return clone(initial);
    return {
      ...clone(initial),
      ...stored,
      story: initial.story,
      condition: migrateCondition(initial.id, stored.condition, initial.condition),
      memories: clone(initial.memories),
      stats: { ...initial.stats, ...stored.stats },
      attributes: { ...initial.attributes, ...stored.attributes },
      inventory: mergeInventory(initial.id, initial.inventory, stored.inventory || []),
      equipped: normalizeEquipped(stored.equipped ?? clone(initial.equipped || []), mergeInventory(initial.id, initial.inventory, stored.inventory || [])),
      currency: mergeCurrency(initial.currency, stored),
      resourceUses: stored.resourceUses || {},
      sheetImage: stored.sheetImage ?? null,
      sheetImageType: stored.sheetImageType ?? null,
      spellState: stored.spellState ?? null,
      photos: stored.photos ?? [],
      pendingTrades: (stored.pendingTrades ?? []).filter(t => 
        !(stored.rejectedTradeIds || []).includes(t.id)
      ),
      rejectedTradeIds: stored.rejectedTradeIds ?? [],
    };
  });
  return { characters, activity: saved.activity || {} };
}
const EMPTY_CURRENCY = { pc: 0, pp: 0, pe: 0, po: 0, ppt: 0 };
const CURRENCY_LABELS = { pc: "PC|Cobre", pp: "PP|Plata", po: "PO|Oro", ppt: "PPT|Platino" };
const SLOT_LABELS = {
  "main-hand": "Mano principal", "off-hand": "Mano secundaria", "two-hands": "Dos manos",
  armor: "Armadura", shield: "Escudo", focus: "Foco", head: "Cabeza", neck: "Cuello",
  body: "Cuerpo", back: "Espalda", belt: "Cinturon", feet: "Pies", hands: "Manos",
  "ring-left": "Anillo izquierdo", "ring-right": "Anillo derecho", other: "Otro",
};
const SLOT_BY_ITEM = {
  "espada-ancestral": "main-hand", "cota-malla": "armor", escudo: "shield", jabalina: "main-hand",
  "simbolo-sagrado": "focus", "martillo-jesucristo": "main-hand", lanza: "main-hand", sombrero: "head",
  "collar-padre": "neck", "arco-largo": "two-hands", "espada-corta": "main-hand", cuero: "armor",
  "carcaj-vaelor": "back", espadon: "two-hands", "hacha-mano": "main-hand", "tatuaje-belfegor": "body",
  tajo: "two-hands", "espada-larga": "main-hand", "calavera-magica": "belt", "tomahawk-enano": "main-hand",
  "ropa-comun": "body", "ropa-viajero": "body", "cuchillo-pequeno": "off-hand",
  "armadura-cuero": "armor", "armadura-acolchada": "armor", "armadura-cuero-tachonado": "armor", "cuero": "armor", "cuero-tachonado": "armor",
  "camisa-malla": "armor", "cota-escamas": "armor", "coraza": "armor", "media-armadura": "armor",
  "pieles": "armor", "armadura-bandas": "armor", "cota-guarnecida": "armor", "armadura-placas": "armor",
  "herramientas-herrero": "other", "carta-gremio": "other",
};

const ITEM_DATABASE_2014 = [
  // ══════════════════════════════════════════════════════════════════
  // LA CIUDADELA SOMBRIA — Tesoros oficiales (Cuentos del Portal Bostezante)
  // ══════════════════════════════════════════════════════════════════
  ['bolsa-goblin-z3', 'Bolsa de monedas (goblin)', 'Tesoro', 0.2, 4, 'Contiene 23 PP y 4 PO. Zona 3, cadaver de goblin en el pozo.', 'Ciudadela Sombria'],
  ['flecha-magica', 'Flecha +1', 'Equipo', 0.05, 25, '+1 a impactar y al dano. Hallada en aljaba de esqueleto. Zona 5.', 'Ciudadela Sombria'],
  ['zafiro-pequeno', 'Zafiro pequeno (10 PO)', 'Tesoro', 0.05, 10, 'Piedra preciosa azul intenso. Habia cinco en el barril de mephits. Zona 12.', 'Ciudadela Sombria'],
  ['ficha-pluma-quaal', 'Ficha de pluma de Quaal (arbol)', 'Tesoro', 0.1, 75, 'Objeto magico: invoca un arbol grande. Pertenecia a Yusdrayl. Zona 15.', 'Ciudadela Sombria'],
  ['pergamino-abrir', 'Pergamino de abrir', 'Consumible', 0.1, 50, 'Nivel 2 arcano: abre cerraduras o desbloquea objetos cerrados magicamente. Zona 15. Nadie del grupo puede usarlo actualmente (lista de mago/hechicero/bardo). Considerar vender.', 'Ciudadela Sombria'],
  ['pergamino-armadura-mago', 'Pergamino de armadura de mago', 'Consumible', 0.1, 50, 'Nivel 1 arcano: CA 13 + Destreza para el objetivo durante 8 horas. Zona 15. Nadie del grupo puede usarlo actualmente (lista de mago/hechicero). Considerar vender.', 'Ciudadela Sombria'],
  ['pergamino-trepar', 'Pergamino de trepar cual aracnido', 'Consumible', 0.1, 50, 'Nivel 2 arcano: el objetivo puede escalar paredes y techos durante 1 hora. Zona 15. Nadie del grupo puede usarlo actualmente (lista de mago/hechicero/brujo). Considerar vender.', 'Ciudadela Sombria'],
  ['elixir-salud', 'Elixir de salud (3 dosis)', 'Consumible', 0.5, 120, 'Cada dosis elimina: ceguera, sordera, paralisis o veneno. Zona 15.', 'Ciudadela Sombria'],
  ['figurita-jade-pequena', 'Figurita de jade de dragon (15 PO)', 'Tesoro', 0.2, 15, 'Figura menuda de jade con forma de dragon. Cuatro sobre el altar + una quinta en el pozo. Zona 21.', 'Ciudadela Sombria'],
  ['figurita-jade-grande', 'Figurita de jade de dragon (20 PO)', 'Tesoro', 0.5, 20, 'Figurita de jade mayor, en el nido de Calcryx. Zona 35.', 'Ciudadela Sombria'],
  ['caliz-cristal', 'Caliz de cristal (5 PO)', 'Tesoro', 0.3, 5, 'Caliz fino de cristal del nido de Calcryx. Zona 35.', 'Ciudadela Sombria'],
  ['vajilla-plata', 'Pieza de vajilla de plata elegante (1 PO)', 'Tesoro', 0.2, 1, 'Una pieza de la vajilla fina de plata del nido de Calcryx. Habia 24 en total. Zona 35.', 'Ciudadela Sombria'],
  ['estuche-khundrukar', 'Estuche de pergamino de Khundrukar', 'Tesoro', 0.2, 100, 'Estuche de hueso con inscripcion "Khundrukar" en runas enanas. Vale 100 PO en comunidades enanas. Zona 35.', 'Ciudadela Sombria'],
  ['anillo-oro-zafiro', 'Anillo de oro con zafiro (25 PO)', 'Tesoro', 0.1, 25, 'Anillo de oro con zafiro incrustado. Perdido en el pozo de los bandidos goblins. Zona 36.', 'Ciudadela Sombria'],
  ['jarra-plata-enana', 'Jarra de plata de manufactura enana (50 PO)', 'Tesoro', 1, 50, 'Jarra de plata con trabajo fino enano. Contiene vino goblin asqueroso. Zona 32.', 'Ciudadela Sombria'],
  ['anillo-karakas', 'Anillo de oro de Karakas (10 PO)', 'Tesoro', 0.1, 10, 'Anillo de oro con nombre de Karakas grabado en el dedo del explorador muerto. Zona 30.', 'Ciudadela Sombria'],
  ['piedra-preciosa-25', 'Piedra preciosa (25 PO)', 'Tesoro', 0.05, 25, 'Gema hallada entre los restos de los exploradores. Habia tres (25 PO cada una). Zona 30.', 'Ciudadela Sombria'],
  ['pergamino-fuego-faerico', 'Pergamino de fuego faerico', 'Consumible', 0.1, 50, 'Nivel 1: rodea de luz faerica a criaturas u objetos. Da ventaja en ataques contra ellos. 1 minuto. Zona 41. Nadie del grupo puede usarlo actualmente (lista de bardo/druida/brujo). Considerar vender.', 'Ciudadela Sombria'],
  ['pergamino-retirada', 'Pergamino de retirada expeditiva', 'Consumible', 0.1, 50, 'Nivel 1 arcano: accion adicional para correr o saltar durante 10 minutos. Zona 41. Nadie del grupo puede usarlo actualmente (lista de mago/hechicero/brujo). Considerar vender.', 'Ciudadela Sombria'],
  ['estatua-agata-corellon', 'Estatua de agata de Corellon Larethian (30 PO)', 'Tesoro', 0.5, 30, 'Estatua delicada de agata que representa a la deidad elfa Corellon Larethian. Zona 42.', 'Ciudadela Sombria'],
  ['daga-ceremonial', 'Daga ceremonial (125 PO)', 'Equipo', 1, 125, 'Daga de elaboracion exquisita con decoracion ceremonial. Del sacerdote dragon.', 'Ciudadela Sombria'],
  ['anillo-plata-sacerdote', 'Anillo de plata (15 PO)', 'Tesoro', 0.1, 15, 'Anillo de plata ornamentado. Habia dos en el sarcofago del sacerdote dragon.', 'Ciudadela Sombria'],
  ['amuleto-plata-sacerdote', 'Amuleto de plata (15 PO)', 'Tesoro', 0.2, 15, 'Amuleto de plata con motivos draconicos. Hallado en el sarcofago del sacerdote dragon.', 'Ciudadela Sombria'],
  ['pergamino-orden-imperiosa', 'Pergamino de orden imperiosa', 'Consumible', 0.1, 50, 'Nivel 1 divino: criatura objetivo obedece una orden de una sola palabra si falla salvacion de SAB CD 13. Puede usarlo Miguel Angel (clerigo) o Arthas (paladin, desde nivel 2).', 'Ciudadela Sombria'],
  ['pergamino-curar-n2', 'Pergamino de curar heridas (nv 2)', 'Consumible', 0.1, 150, 'Nivel 2: restaura 2d8+3 PG. Del sarcofago del sacerdote dragon. Puede usarlo Miguel Angel (clerigo) o Nilux (explorador, desde nivel 2).', 'Ciudadela Sombria'],
  ['pergamino-infligir-n2', 'Pergamino de infligir heridas (nv 2)', 'Consumible', 0.1, 150, 'Nivel 2 de contacto: inflige 4d10 de dano necrotico. Del sarcofago del sacerdote dragon. Solo Miguel Angel (clerigo) puede usarlo en el grupo.', 'Ciudadela Sombria'],
  ['pergamino-saeta-n2', 'Pergamino de saeta guia (nv 2)', 'Consumible', 0.1, 150, 'Nivel 2: 4d6 radiante y ventaja en siguiente ataque contra el objetivo. Del sarcofago. Solo Miguel Angel (clerigo) puede usarlo en el grupo.', 'Ciudadela Sombria'],
  ['pocion-resistencia-fuego', 'Pocion de resistencia (fuego)', 'Consumible', 0.5, 150, 'Resistencia al dano de fuego durante 1 hora. Hallada en la sala de la vela.', 'Ciudadela Sombria'],
  ['silbato-llamador-nocturno', 'Silbato Llamador Nocturno', 'Equipo', 0.1, 0, 'Silbato de cristal con nombre en enano. Objeto magico unico. Ver apendice del libro.', 'Ciudadela Sombria'],
  ['varita-enmaranar', 'Varita de enmaranar', 'Equipo', 1, 500, 'Varita magica que lanza enmaranar. Pertenecia a Belak el Paria. Infrecuente.', 'Ciudadela Sombria'],
  ['anillo-sellar-hucrele', 'Anillo de sellar Hucrele (20 PO)', 'Tesoro', 0.1, 20, 'Anillo de oro con sello Hucrele. Lo llevaba Sharwyn. Recompensa 125 PO si se devuelve a Kerowyn.', 'Ciudadela Sombria'],
  ['fruta-curativa', 'Fruta curativa de la Ciudadela', 'Consumible', 0.2, 50, 'Fruta magica del Arbol de Gulthias. Se vende en Oakhurst por unas 50 PO.', 'Ciudadela Sombria'],
  ['antorcha-verde', 'Antorcha de llama permanente (verde)', 'Equipo', 1, 0, 'Antorcha con conjuro de llama permanente de color verde. Objeto magico unico.', 'Ciudadela Sombria'],

  // ══════════════════════════════════════════════════════════════════
  // LA FORJA DE LA FURIA — Tesoros (Cuentos del Portal Bostezante)
  // ══════════════════════════════════════════════════════════════════
  ['lingote-adamantita', 'Lingote de adamantita', 'Tesoro', 5, 500, 'Metal mas duro conocido. Muy valioso para herreros de elite.', 'Forja de la Furia'],
  ['collar-oro-rubies', 'Collar de oro con rubies (900 PO)', 'Tesoro', 0.3, 900, 'Collar de oro con rubies engarzados hallado en la forja sin usar. Zona de la Forja.', 'Forja de la Furia'],
  ['anillo-almacenamiento', 'Anillo de almacenamiento de conjuros', 'Equipo', 0.05, 5000, 'Objeto magico muy raro: almacena conjuros para ser lanzados por el portador.', 'Forja de la Furia'],
  ['rubi-1000po', 'Rubi (1.000 PO)', 'Tesoro', 0.05, 1000, 'Piedra preciosa de color rojo transparente. Hallado en la molleja petrea del lacero.', 'Forja de la Furia'],
  ['esmeralda-500po', 'Esmeralda (500 PO)', 'Tesoro', 0.05, 500, 'Piedra preciosa verde brillante. Habia dos en la molleja del lacero.', 'Forja de la Furia'],
  ['esmeralda-espada', 'Espada larga +1 con esmeralda (110 PO)', 'Equipo', 3, 110, 'Espada larga con incrustacion de esmeralda bañada en plata (110 PO). Zona del esqueleto enano.', 'Forja de la Furia'],
  ['pocion-fuerza-gigante', 'Pocion de fuerza de gigante de colina', 'Consumible', 0.5, 200, 'Fuerza se convierte en 21 durante 1 hora. Infrecuente.', 'Forja de la Furia'],
  ['lingote-hierro-negro', 'Lingote de hierro negro', 'Tesoro', 5, 25, 'Hierro de alta calidad de las forjas profundas.', 'Forja de la Furia'],

  // ══════════════════════════════════════════════════════════════════
  // POCIONES MAGICAS — Valores oficiales DMG (comun/infrecuente = mitad del valor base)
  // ══════════════════════════════════════════════════════════════════
  ['pocion-curacion', 'Pocion de curacion', 'Consumible', 0.5, 50, '2d4+2 PG al beberla. Comun (50 PO).', 'General'],
  ['pocion-curacion-mayor', 'Pocion de curacion mayor', 'Consumible', 0.5, 250, '4d4+4 PG al beberla. Infrecuente (250 PO).', 'General'],
  ['pocion-curacion-superior', 'Pocion de curacion superior', 'Consumible', 0.5, 2500, '8d4+8 PG al beberla. Rara (2.500 PO).', 'General'],
  ['pocion-curacion-suprema', 'Pocion de curacion suprema', 'Consumible', 0.5, 25000, '10d4+20 PG al beberla. Muy rara (25.000 PO).', 'General'],
  ['antitonxina', 'Antitoxina (vial)', 'Consumible', 0.1, 50, 'Ventaja en tiradas de salvacion contra veneno durante 1 hora. No afecta a muertos vivientes.', 'General'],
  ['agua-bendita', 'Agua bendita (frasco)', 'Consumible', 1, 25, '2d6 radiante a infernales y muertos vivientes. Cuesta crear: 1 h + 25 PO en plata en polvo + espacio nivel 1.', 'General'],
  ['aceite-frasco', 'Aceite (frasco)', 'Consumible', 1, 0.1, 'Inflige 5 de fuego adicional si el objetivo recibe dano de fuego en 1 minuto. Cubre 5 pies cuadrados.', 'General'],
  ['acido-vial', 'Acido (vial)', 'Consumible', 0.5, 25, 'Ataque a distancia improvisado: 2d6 de dano de acido si impacta.', 'General'],
  ['veneno-basico', 'Veneno basico (vial)', 'Consumible', 0, 100, 'Aplica en arma o municion. CD 10 CON o 1d4 veneno.', 'General'],
  ['fuego-alquimista', 'Fuego de alquimista (frasco)', 'Consumible', 1, 50, 'Ataque a distancia: 1d4 de fuego por asalto hasta extinguirlo con accion. Dura hasta ser apagado.', 'General'],

  // ══════════════════════════════════════════════════════════════════
  // ARMADURAS — Precios oficiales PHB
  // ══════════════════════════════════════════════════════════════════
  ['armadura-acolchada', 'Armadura acolchada', 'Equipo', 8, 5, 'CA 11 + Des. Ligera. Desventaja en Sigilo.', 'General'],
  ['armadura-cuero', 'Armadura de cuero', 'Equipo', 10, 10, 'CA 11 + Des. Ligera.', 'General'],
  ['armadura-cuero-tachonado', 'Armadura de cuero tachonado', 'Equipo', 13, 45, 'CA 12 + Des. Ligera.', 'General'],
  ['camisa-malla', 'Camisa de malla', 'Equipo', 20, 50, 'CA 13 + Des (max 2). Media.', 'General'],
  ['cota-escamas', 'Cota de escamas', 'Equipo', 45, 50, 'CA 14 + Des (max 2). Media. Desventaja en Sigilo.', 'General'],
  ['coraza', 'Coraza', 'Equipo', 20, 400, 'CA 14 + Des (max 2). Media.', 'General'],
  ['media-armadura', 'Media armadura', 'Equipo', 20, 750, 'CA 15 + Des (max 2). Media. Desventaja en Sigilo.', 'General'],
  ['pieles', 'Pieles', 'Equipo', 45, 10, 'CA 12 + Des (max 2). Media.', 'General'],
  ['armadura-bandas', 'Armadura de bandas', 'Equipo', 55, 200, 'CA 17. Pesada. Fuerza 15. Desventaja en Sigilo.', 'General'],
  ['cota-guarnecida', 'Cota guarnecida', 'Equipo', 40, 30, 'CA 14. Pesada. Desventaja en Sigilo.', 'General'],
  ['cota-malla', 'Cota de malla', 'Equipo', 55, 75, 'CA 16. Pesada. Fuerza 13. Desventaja en Sigilo.', 'General'],
  ['armadura-placas', 'Armadura de placas', 'Equipo', 65, 1500, 'CA 18. Pesada. Fuerza 15. Desventaja en Sigilo.', 'General'],
  ['escudo', 'Escudo', 'Equipo', 6, 10, '+2 CA mientras lo empunas. Requiere una mano.', 'General'],

  // ══════════════════════════════════════════════════════════════════
  // ARMAS SENCILLAS CUERPO A CUERPO — Precios oficiales PHB
  // ══════════════════════════════════════════════════════════════════
  ['baston', 'Baston', 'Equipo', 4, 0.2, '1d6 contundente. Versatil (1d8). 2 PP.', 'General'],
  ['daga', 'Daga', 'Equipo', 1, 2, '1d4 perforante. Arrojadiza (6/18 m), ligera, sutil.', 'General'],
  ['garrote', 'Garrote', 'Equipo', 2, 0.1, '1d4 contundente. Ligero. 1 PP.', 'General'],
  ['garrote-grande', 'Garrote grande', 'Equipo', 10, 0.2, '1d8 contundente. A dos manos. 2 PP.', 'General'],
  ['hacha-mano', 'Hacha de mano', 'Equipo', 2, 5, '1d6 cortante. Arrojadiza (6/18 m), ligera.', 'General'],
  ['hoz', 'Hoz', 'Equipo', 2, 1, '1d4 cortante. Ligera.', 'General'],
  ['jabalina', 'Jabalina', 'Equipo', 2, 0.5, '1d6 perforante. Arrojadiza (9/36 m). 5 PP.', 'General'],
  ['lanza', 'Lanza', 'Equipo', 3, 1, '1d6 perforante. Arrojadiza (6/18 m), versatil (1d8).', 'General'],
  ['martillo-ligero', 'Martillo ligero', 'Equipo', 2, 2, '1d4 contundente. Arrojadizo (6/18 m), ligero.', 'General'],
  ['maza', 'Maza', 'Equipo', 4, 5, '1d6 contundente.', 'General'],

  // ARMAS SENCILLAS A DISTANCIA
  ['arco-corto', 'Arco corto', 'Equipo', 2, 25, '1d6 perforante. Municion (24/96 m), a dos manos.', 'General'],
  ['ballesta-ligera', 'Ballesta ligera', 'Equipo', 5, 25, '1d8 perforante. Municion (24/96 m), a dos manos, recarga.', 'General'],
  ['dardo', 'Dardo', 'Equipo', 0.25, 0.05, '1d4 perforante. Arrojadizo (6/18 m), sutil. 5 PE cada uno.', 'General'],
  ['honda', 'Honda', 'Equipo', 0, 0.1, '1d4 contundente. Municion (9/36 m). 1 PP.', 'General'],

  // ARMAS MARCIALES CUERPO A CUERPO
  ['alabarda', 'Alabarda', 'Equipo', 6, 20, '1d10 cortante. A dos manos, gran alcance, pesada.', 'General'],
  ['cimitarra', 'Cimitarra', 'Equipo', 3, 25, '1d6 cortante. Ligera, sutil.', 'General'],
  ['espada-corta', 'Espada corta', 'Equipo', 2, 10, '1d6 perforante. Ligera, sutil.', 'General'],
  ['espada-larga', 'Espada larga', 'Equipo', 3, 15, '1d8 cortante. Versatil (1d10).', 'General'],
  ['espadon', 'Espadon', 'Equipo', 6, 50, '2d6 cortante. A dos manos, pesada.', 'General'],
  ['estoque', 'Estoque', 'Equipo', 2, 25, '1d8 perforante. Sutil.', 'General'],
  ['flagelo', 'Flagelo', 'Equipo', 2, 10, '1d8 contundente.', 'General'],
  ['guja', 'Guja', 'Equipo', 6, 20, '1d10 cortante. A dos manos, gran alcance, pesada.', 'General'],
  ['hacha-dos-manos', 'Hacha a dos manos', 'Equipo', 7, 30, '1d12 cortante. A dos manos, pesada.', 'General'],
  ['hacha-guerra', 'Hacha de guerra', 'Equipo', 4, 10, '1d8 cortante. Versatil (1d10).', 'General'],
  ['lanza-caballeria', 'Lanza de caballeria', 'Equipo', 6, 10, '1d12 perforante. Gran alcance, especial. Desventaja a 1.5 m o sin montura.', 'General'],
  ['latigo', 'Latigo', 'Equipo', 3, 2, '1d4 cortante. Gran alcance, sutil.', 'General'],
  ['lucero-alba', 'Lucero del alba', 'Equipo', 4, 15, '1d8 perforante.', 'General'],
  ['martillo-guerra', 'Martillo de guerra', 'Equipo', 2, 15, '1d8 contundente. Versatil (1d10).', 'General'],
  ['maza-dos-manos', 'Maza a dos manos', 'Equipo', 10, 10, '2d6 contundente. A dos manos, pesada.', 'General'],
  ['pica', 'Pica', 'Equipo', 18, 5, '1d10 perforante. A dos manos, gran alcance, pesada.', 'General'],
  ['pico-guerra', 'Pico de guerra', 'Equipo', 2, 5, '1d8 perforante.', 'General'],
  ['tridente', 'Tridente', 'Equipo', 4, 5, '1d6 perforante. Arrojadizo (6/18 m), versatil (1d8).', 'General'],
  ['red', 'Red', 'Equipo', 3, 1, 'Especial: atrapa criaturas de tamano Grande o menor. Arrojadiza (1.5/4.5 m). 1 PO.', 'General'],

  // ARMAS MARCIALES A DISTANCIA
  ['arco-largo', 'Arco largo', 'Equipo', 2, 50, '1d8 perforante. Municion (45/180 m), a dos manos, pesado.', 'General'],
  ['ballesta-mano', 'Ballesta de mano', 'Equipo', 3, 75, '1d6 perforante. Ligera, municion (9/36 m), recarga.', 'General'],
  ['ballesta-pesada', 'Ballesta pesada', 'Equipo', 18, 50, '1d10 perforante. A dos manos, municion (30/120 m), pesada, recarga.', 'General'],
  ['cerbatana', 'Cerbatana', 'Equipo', 1, 10, '1 perforante. Municion (7.5/30 m), recarga.', 'General'],

  // ══════════════════════════════════════════════════════════════════
  // EQUIPO DE AVENTUREROS — Precios oficiales PHB
  // ══════════════════════════════════════════════════════════════════
  ['abrojos', 'Abrojos (bolsa)', 'Consumible', 2, 1, 'Cubre 3x3 m. CD 15 DES o 1 perforante y velocidad -3 m hasta recuperar 1 PG. 1 PO.', 'General'],
  ['aljaba', 'Aljaba', 'Utilidad', 1, 1, 'Contiene hasta 20 flechas.', 'General'],
  ['anillo-sellar', 'Anillo de sellar', 'Utilidad', 0, 5, 'Sello personal para lacrar documentos. 5 PO.', 'General'],
  ['ariete-portatil', 'Ariete portatil', 'Utilidad', 35, 4, '+4 en pruebas de Fuerza para echar puertas abajo. Ventaja si un aliado ayuda.', 'General'],
  ['balanza-mercader', 'Balanza de mercader', 'Utilidad', 3, 5, 'Pesa objetos hasta 5 lb. Util para valorar mercancias.', 'General'],
  ['bolas-metal', 'Bolas de metal (bolsa)', 'Consumible', 2, 1, 'Cubre 3x3 m. CD 10 DES o derribado. A media velocidad no hay tirada.', 'General'],
  ['bolsa', 'Bolsa', 'Utilidad', 0.5, 0.5, 'Contiene hasta 20 balas de honda o 50 dardos. 5 PP.', 'General'],
  ['botella-cristal', 'Botella de cristal', 'Utilidad', 2, 2, 'Contenedor de vidrio de calidad. 2 PO.', 'General'],
  ['cadena', 'Cadena (3 m)', 'Utilidad', 10, 5, 'CD 20 de Fuerza para romper. 5 PO.', 'General'],
  ['campana', 'Campana', 'Utilidad', 0, 1, 'Campana simple de metal. 1 PO.', 'General'],
  ['candelabro', 'Candelabro', 'Utilidad', 1, 5, 'Sostiene velas. 5 PP.', 'General'],
  ['cantimplora', 'Cantimplora', 'Utilidad', 5, 0.2, 'Capacidad 4 litros de liquido. 2 PP.', 'General'],
  ['catalejo', 'Catalejo', 'Utilidad', 1, 1000, 'Objetos a distancia parecen 2 veces mas cercanos. 1.000 PO.', 'General'],
  ['cerradura', 'Cerradura', 'Utilidad', 1, 10, 'CD 15 con herramientas de ladron para abrir sin llave.', 'General'],
  ['cesta', 'Cesta', 'Utilidad', 2, 0.4, 'Contenedor de mimbre. 4 PP.', 'General'],
  ['cofre', 'Cofre', 'Utilidad', 25, 5, 'Contenedor de madera y metal. 5 PO.', 'General'],
  ['cuerda-canamo', 'Cuerda de canamo (50 pies)', 'Consumible', 0.2, 1, 'Aguanta 1.000 lb. Se gasta con el uso. 1 PO.', 'General'],
  ['cuerda-seda', 'Cuerda de seda (50 pies)', 'Consumible', 0.1, 10, 'Aguanta 750 lb. Mas ligera. 10 PO.', 'General'],
  ['cubo', 'Cubo', 'Utilidad', 2, 0.5, 'Cubo de metal o madera. 5 PP.', 'General'],
  ['escalera', 'Escalera (3 m)', 'Utilidad', 25, 0.1, 'Escalera de madera de 10 pies (3 m). 1 PP.', 'General'],
  ['espejo-acero', 'Espejo de acero', 'Utilidad', 0.5, 5, 'Ver alrededor de esquinas o en oscuridad con luz. 5 PO.', 'General'],
  ['esposas', 'Esposas', 'Utilidad', 6, 2, 'CD 20 de Des con herramientas de ladron para escapar. CD 20 FUE para romper. 2 PO.', 'General'],
  ['estuche-mapa', 'Estuche para mapa o pergamino', 'Utilidad', 1, 1, 'Tubo cilindrco de cuero para proteger documentos. 1 PO.', 'General'],
  ['garfio-escalada', 'Garfio de escalada', 'Utilidad', 4, 2, 'Gancho de hierro para asegurar cuerda a salientes. 2 PO.', 'General'],
  ['jabon', 'Jabon', 'Consumible', 0, 0.02, 'Barra de jabon. 2 PE.', 'General'],
  ['lampara', 'Lampara', 'Utilidad', 1, 0.5, 'Ilumina 4.5 m de luz brillante y 9 m de tenue. 1 hora por frasco de aceite. 5 PP.', 'General'],
  ['linterna-ojo-buey', 'Linterna de ojo de buey', 'Utilidad', 2, 10, 'Cono de 18 m de luz brillante y 18 m de tenue. 6 horas por frasco de aceite. 10 PO.', 'General'],
  ['linterna-sorda', 'Linterna sorda', 'Utilidad', 2, 5, 'Esfera de 6 m de luz brillante y 6 m de tenue. 6 horas por frasco de aceite. 5 PO.', 'General'],
  ['lupa', 'Lupa', 'Utilidad', 0, 100, 'Ventaja en pruebas de Percepcion o Historia para examinar objetos pequenos. 100 PO.', 'General'],
  ['manta', 'Manta', 'Utilidad', 3, 0.5, 'Manta de lana gruesa. 5 PP.', 'General'],
  ['martillo', 'Martillo', 'Utilidad', 3, 1, 'Clava pitones y realiza reparaciones basicas. 1 PO.', 'General'],
  ['mazo', 'Mazo (herramienta)', 'Utilidad', 10, 2, 'Martillo grande de madera. 2 PO.', 'General'],
  ['mochila', 'Mochila', 'Utilidad', 5, 2, 'Capacidad: 30 lb o 0.03 m3. 2 PO.', 'General'],
  ['odre', 'Odre', 'Utilidad', 5, 0.2, 'Capacidad: 4 litros. 2 PP.', 'General'],
  ['olla-hierro', 'Olla de hierro', 'Utilidad', 10, 1, 'Para cocinar. 1 PO.', 'General'],
  ['pala', 'Pala', 'Utilidad', 5, 2, 'Para cavar. 2 PO.', 'General'],
  ['palanqueta', 'Palanqueta', 'Utilidad', 5, 2, 'Ventaja en pruebas de Fuerza para abrir objetos. 2 PO.', 'General'],
  ['papel-hoja', 'Papel (hoja)', 'Utilidad', 0, 0.2, 'Hoja de papel de calidad. 2 PP.', 'General'],
  ['perfume-vial', 'Perfume (vial)', 'Utilidad', 0, 5, 'Fragancia de calidad en vial pequeno. 5 PO.', 'General'],
  ['pergamino-hoja', 'Pergamino (hoja)', 'Utilidad', 0, 0.1, 'Hoja de pergamino para escribir. 1 PP.', 'General'],
  ['petate', 'Petate', 'Utilidad', 7, 0.1, 'Para descanso. Necesario para descanso largo en la naturaleza. 1 PP.', 'General'],
  ['pico-minero', 'Pico de minero', 'Utilidad', 10, 2, 'Para excavar roca. 2 PO.', 'General'],
  ['piedra-afilar', 'Piedra de afilar', 'Utilidad', 1, 0.01, 'Afila armas metalicas. 1 PE.', 'General'],
  ['pinchos-hierro', 'Pinchos de hierro (10)', 'Utilidad', 5, 1, 'Para bloquear puertas o asegurar objetos. 1 PO.', 'General'],
  ['piton', 'Piton', 'Consumible', 0.25, 0.05, 'Clavo de hierro para asegurar cuerda. 5 PE.', 'General'],
  ['pluma-escribir', 'Pluma (para escribir)', 'Utilidad', 0, 0.02, 'Pluma de ave para escritura. 2 PE.', 'General'],
  ['polipasto', 'Polipasto', 'Utilidad', 10, 1, 'Polea para izar cargas pesadas. 1 PO.', 'General'],
  ['raciones', 'Raciones (1 dia)', 'Consumible', 2, 0.5, 'Comida seca para un dia de viaje. 5 PP.', 'General'],
  ['reloj-arena', 'Reloj de arena', 'Utilidad', 1, 25, 'Mide intervalos de tiempo de 1 hora. 25 PO.', 'General'],
  ['ropas-comunes', 'Ropas comunes', 'Equipo', 3, 0.5, 'Vestimenta cotidiana sencilla. 5 PP.', 'General'],
  ['ropas-calidad', 'Ropas de calidad', 'Equipo', 6, 15, 'Ropa de buena confeccion para eventos formales. 15 PO.', 'General'],
  ['ropas-viaje', 'Ropas de viaje', 'Equipo', 4, 2, 'Ropa resistente y comoda para el camino. 2 PO.', 'General'],
  ['ropas-disfraz', 'Ropas de disfraz', 'Equipo', 3, 1, 'Ropa variada para crear disfraces. 1 PO.', 'General'],
  ['saco', 'Saco', 'Utilidad', 0.5, 0.01, 'Saco de tela o cuero. 1 PE.', 'General'],
  ['saquito-componentes', 'Saquito de componentes', 'Utilidad', 2, 25, 'Bolsa con materiales para lanzar conjuros. 25 PO.', 'General'],
  ['silbato-supervivencia', 'Silbato de supervivencia', 'Utilidad', 0, 0.05, 'Silbato de metal audible a gran distancia. 5 PE.', 'General'],
  ['tienda-dos-personas', 'Tienda para dos personas', 'Utilidad', 20, 2, 'Refugio portatil para dos. 2 PO.', 'General'],
  ['tinta-botella', 'Tinta (botella de 1 onza)', 'Utilidad', 0, 10, 'Tinta negra de calidad. 10 PO.', 'General'],
  ['tiza', 'Tiza (1 trozo)', 'Utilidad', 0, 0.01, 'Marca paredes y suelos. 1 PE.', 'General'],
  ['trampa-caza', 'Trampa para cazar', 'Utilidad', 25, 5, 'Inmoviliza criaturas que la pisen. CD 13 FUE para escapar. 5 PO.', 'General'],
  ['tunica', 'Tunica', 'Equipo', 4, 0.1, 'Prenda simple de una pieza. 1 PO.', 'General'],
  ['utensilios-cocina', 'Utensilios de cocina', 'Utilidad', 8, 0.2, 'Olla, platos, cubiertos y utensilios basicos. 2 PP.', 'General'],
  ['utiles-escalada', 'Utiles de escalada', 'Utilidad', 12, 25, 'Garfio, pitones y correas. Ventaja en trepar, descanso en pared. 25 PO.', 'General'],
  ['utiles-sanador', 'Utiles de sanador', 'Utilidad', 3, 5, 'Estabiliza criaturas a 0 PG como accion. 10 usos. 5 PO.', 'General'],
  ['vara', 'Vara (3 m)', 'Utilidad', 7, 0.05, 'Palo largo de 10 pies (3 m). 5 PE.', 'General'],
  ['vela', 'Vela', 'Consumible', 0, 0.01, 'Luz tenue 1.5 m. Dura 1 hora. 1 PE.', 'General'],
  ['vial', 'Vial', 'Utilidad', 0, 1, 'Pequeno contenedor de vidrio hermetico. 1 PO.', 'General'],
  ['yesquero', 'Yesquero', 'Utilidad', 1, 0.5, 'Encender fuego en 1 accion (o 1 min si falla). 5 PP.', 'General'],

  // Municion
  ['flechas', 'Flechas (20)', 'Consumible', 0.05, 1, 'Municion para arco corto o largo. 1 PO por 20.', 'General'],
  ['virotes', 'Virotes de ballesta (20)', 'Consumible', 1.5, 1, 'Municion para ballesta. 1 PO por 20.', 'General'],
  ['balas-honda', 'Balas de honda (20)', 'Consumible', 1.5, 0.04, 'Municion para honda. 4 PE por 20.', 'General'],
  ['dardos-cerbatana', 'Dardos de cerbatana (50)', 'Consumible', 1, 1, 'Municion para cerbatana. 1 PO por 50.', 'General'],

  // Canalizadores arcanos (PHB)
  ['cristal-arcano', 'Cristal (canalizador arcano)', 'Equipo', 1, 10, 'Canalizador arcano para conjuros. 10 PO.', 'General'],
  ['baston-arcano', 'Baston (canalizador arcano)', 'Equipo', 4, 5, 'Canalizador arcano de baston. 5 PO.', 'General'],
  ['orbe-arcano', 'Orbe (canalizador arcano)', 'Equipo', 3, 20, 'Canalizador arcano de orbe. 20 PO.', 'General'],
  ['vara-arcana', 'Vara (canalizador arcano)', 'Equipo', 0, 10, 'Canalizador arcano de vara. 10 PO.', 'General'],
  ['varita-arcana', 'Varita (canalizador arcano)', 'Equipo', 0, 10, 'Canalizador arcano de varita. 10 PO.', 'General'],
  ['simbolo-sagrado-amuleto', 'Simbolo sagrado (amuleto)', 'Equipo', 1, 5, 'Foco para conjuros divinos. 5 PO.', 'General'],
  ['simbolo-sagrado-emblema', 'Simbolo sagrado (emblema)', 'Equipo', 0, 5, 'Simbolo divino sobre escudo o armadura. 5 PO.', 'General'],
  ['relicario', 'Relicario (simbolo sagrado)', 'Equipo', 2, 5, 'Pequena caja con icono sagrado. 5 PO.', 'General'],
  ['libro-conjuros', 'Libro de conjuros', 'Utilidad', 3, 50, '6 conjuros de nivel 1 al inicio. Necesario para el mago. 50 PO.', 'General'],

  // ══════════════════════════════════════════════════════════════════
  // HERRAMIENTAS — Precios oficiales PHB
  // ══════════════════════════════════════════════════════════════════
  ['herr-albanil', 'Herramientas de albanil', 'Utilidad', 8, 10, 'Para trabajo con piedra y mortero. 10 PO.', 'General'],
  ['herr-alfarero', 'Herramientas de alfarero', 'Utilidad', 3, 10, 'Para trabajo con arcilla y ceramica. 10 PO.', 'General'],
  ['herr-carpintero', 'Herramientas de carpintero', 'Utilidad', 6, 8, 'Para trabajo con madera. 8 PO.', 'General'],
  ['herr-cartografo', 'Herramientas de cartografo', 'Utilidad', 6, 15, 'Para crear y leer mapas. 15 PO.', 'General'],
  ['herr-curtidor', 'Herramientas de curtidor', 'Utilidad', 5, 5, 'Para trabajo con cuero y pieles. 5 PO.', 'General'],
  ['herr-ebanista', 'Herramientas de ebanista', 'Utilidad', 5, 1, 'Para trabajo con madera fina. 1 PO.', 'General'],
  ['herr-herrero', 'Herramientas de herrero', 'Utilidad', 8, 20, 'Para trabajo con metales. 20 PO.', 'General'],
  ['herr-joyero', 'Herramientas de joyero', 'Utilidad', 2, 25, 'Para trabajo con gemas y metales preciosos. 25 PO.', 'General'],
  ['herr-manitas', 'Herramientas de manitas', 'Utilidad', 10, 50, 'Para reparaciones de todo tipo. 50 PO.', 'General'],
  ['herr-soplador', 'Herramientas de soplador de vidrio', 'Utilidad', 5, 30, 'Para trabajo con vidrio. 30 PO.', 'General'],
  ['herr-tejedor', 'Herramientas de tejedor', 'Utilidad', 5, 1, 'Para tejer telas y prendas. 1 PO.', 'General'],
  ['herr-zapatero', 'Herramientas de zapatero', 'Utilidad', 5, 5, 'Para trabajo con calzado y cuero. 5 PO.', 'General'],
  ['suministros-alquimista', 'Suministros de alquimista', 'Utilidad', 8, 50, 'Para crear pociones y acidos. 50 PO.', 'General'],
  ['suministros-caligrafos', 'Suministros de calígrafos', 'Utilidad', 5, 10, 'Para escritura ornamental y documentos. 10 PO.', 'General'],
  ['suministros-cervecero', 'Suministros de cervecero', 'Utilidad', 9, 20, 'Para elaborar bebidas fermentadas. 20 PO.', 'General'],
  ['suministros-pintor', 'Suministros de pintor', 'Utilidad', 5, 10, 'Para pintar y crear obras de arte. 10 PO.', 'General'],
  ['utiles-cocinero', 'Utiles de cocinero', 'Utilidad', 8, 1, 'Para preparar comida de calidad. 1 PO.', 'General'],
  ['herr-ladron', 'Herramientas de ladron', 'Utilidad', 1, 25, 'Ganzuas y herramientas para cerraduras y trampas. 25 PO.', 'General'],
  ['herr-navegante', 'Herramientas de navegante', 'Utilidad', 2, 25, 'Para navegar y crear rutas maritimas. 25 PO.', 'General'],
  ['utiles-envenenador', 'Utiles de envenenador', 'Utilidad', 2, 50, 'Para crear y aplicar venenos. 50 PO.', 'General'],
  ['utiles-herborista', 'Utiles de herborista', 'Utilidad', 3, 5, 'Para identificar y aplicar hierbas. Necesario para crear antitoxinas y pociones de curacion. 5 PO.', 'General'],
  ['utiles-disfraz', 'Utiles para disfrazarse', 'Utilidad', 3, 25, 'Maquillaje, tinte y accesorios para disfraces. 25 PO.', 'General'],
  ['utiles-falsificar', 'Utiles para falsificar', 'Utilidad', 5, 15, 'Materiales para falsificar documentos. 15 PO.', 'General'],

  // Instrumentos musicales (PHB)
  ['chirimia', 'Chirimia', 'Utilidad', 1, 2, 'Instrumento de viento de madera. 2 PO.', 'General'],
  ['cuerno-musical', 'Cuerno (instrumento)', 'Utilidad', 2, 3, 'Instrumento de viento de metal. 3 PO.', 'General'],
  ['dulcemele', 'Dulcemele', 'Utilidad', 10, 25, 'Instrumento de cuerda percutida. 25 PO.', 'General'],
  ['flauta', 'Flauta', 'Utilidad', 1, 2, 'Instrumento de viento sencillo. 2 PO.', 'General'],
  ['flauta-pan', 'Flauta de pan', 'Utilidad', 2, 12, 'Flauta de varios tubos. 12 PO.', 'General'],
  ['gaita', 'Gaita', 'Utilidad', 6, 30, 'Instrumento de viento con fuelle. 30 PO.', 'General'],
  ['laud', 'Laud', 'Utilidad', 2, 35, 'Instrumento de cuerda pulsada. 35 PO.', 'General'],
  ['lira', 'Lira', 'Utilidad', 2, 30, 'Instrumento de cuerda. 30 PO.', 'General'],
  ['tambor', 'Tambor', 'Utilidad', 3, 6, 'Instrumento de percusion. 6 PO.', 'General'],
  ['viola', 'Viola', 'Utilidad', 1, 30, 'Instrumento de cuerda frotada. 30 PO.', 'General'],

  // ══════════════════════════════════════════════════════════════════
  // MONTURAS Y VEHICULOS — Precios oficiales PHB
  // ══════════════════════════════════════════════════════════════════
  ['burro-mula', 'Burro o mula', 'Utilidad', 0, 8, 'Velocidad 12 m. Capacidad 190 kg. 8 PO.', 'General'],
  ['caballo-guerra', 'Caballo de guerra', 'Utilidad', 0, 400, 'Velocidad 18 m. Capacidad 245 kg. 400 PO.', 'General'],
  ['caballo-monta', 'Caballo de monta', 'Utilidad', 0, 75, 'Velocidad 18 m. Capacidad 218 kg. 75 PO.', 'General'],
  ['caballo-tiro', 'Caballo de tiro', 'Utilidad', 0, 50, 'Velocidad 12 m. Capacidad 245 kg. 50 PO.', 'General'],
  ['camello', 'Camello', 'Utilidad', 0, 50, 'Velocidad 15 m. Capacidad 218 kg. 50 PO.', 'General'],
  ['elefante', 'Elefante', 'Utilidad', 0, 200, 'Velocidad 12 m. Capacidad 600 kg. 200 PO.', 'General'],
  ['mastin', 'Mastin', 'Utilidad', 0, 25, 'Velocidad 12 m. Capacidad 88 kg. 25 PO.', 'General'],
  ['poni', 'Poni', 'Utilidad', 0, 30, 'Velocidad 12 m. Capacidad 102 kg. 30 PO.', 'General'],
  ['alforjas', 'Alforjas', 'Utilidad', 8, 4, 'Par de bolsas para montura. Capacidad 4.5 kg cada una. 4 PO.', 'General'],
  ['carreta', 'Carreta', 'Utilidad', 200, 15, 'Vehiculo de 2 ruedas. Capacidad 91 kg. 15 PO.', 'General'],
  ['carro', 'Carro', 'Utilidad', 400, 35, 'Vehiculo de 4 ruedas. Capacidad 181 kg. 35 PO.', 'General'],
  ['carruaje', 'Carruaje', 'Utilidad', 600, 100, 'Vehiculo cerrado de 4 ruedas para pasajeros. 100 PO.', 'General'],
  ['carro-guerra', 'Carro de guerra', 'Utilidad', 100, 250, 'Vehiculo ligero de combate. 250 PO.', 'General'],
  ['silla-monta', 'Silla de monta', 'Utilidad', 25, 10, 'Para montar a caballo con comodidad. 10 PO.', 'General'],
  ['silla-militar', 'Silla militar', 'Utilidad', 30, 20, 'Ventaja en pruebas para permanecer montado. 20 PO.', 'General'],
  ['silla-exotica', 'Silla exotica', 'Utilidad', 40, 60, 'Para montar en criaturas voladoras o acuaticas. 60 PO.', 'General'],

  // ══════════════════════════════════════════════════════════════════
  // PIEDRAS PRECIOSAS — Valores oficiales DMG
  // ══════════════════════════════════════════════════════════════════
  ['gema-10po', 'Piedra preciosa (10 PO)', 'Tesoro', 0.02, 10, 'Azurita, agata con franjas, cuarzo azul, ojo de agata, hematita, lapislazuli, malaquita, agata musgosa, obsidiana, rodocrosita, ojo de tigre o turquesa.', 'General'],
  ['gema-50po', 'Piedra preciosa (50 PO)', 'Tesoro', 0.02, 50, 'Jaspe sanguineo, cornalina, crisoprasa, citrino, jaspe, piedra de luna, onix, cuarzo, sardonica, cuarzo rosa estrellado o zirconita.', 'General'],
  ['gema-100po', 'Piedra preciosa (100 PO)', 'Tesoro', 0.02, 100, 'Alejandrita, aguamarina, perla negra, espinela azul, peridoto o topacio.', 'General'],
  ['gema-500po', 'Piedra preciosa (500 PO)', 'Tesoro', 0.02, 500, 'Ambar, amatista, crisoberilo, coral, granate, jade, azabache, perla, espinela o turmalina.', 'General'],
  ['gema-1000po', 'Piedra preciosa (1.000 PO)', 'Tesoro', 0.02, 1000, 'Opalo negro, zafiro azul, esmeralda, opalo de fuego, opalo, rubi estrella, zafiro estrella o zafiro amarillo.', 'General'],
  ['gema-5000po', 'Piedra preciosa (5.000 PO)', 'Tesoro', 0.02, 5000, 'Zafiro negro, diamante, jacinto o rubi.', 'General'],

  // ══════════════════════════════════════════════════════════════════
  // OBJETOS MÁGICOS OFICIALES — DMG 5e
  // Formato: [id, nombre, categoria, peso_lb, valor_po, descripcion, fuente]
  // ══════════════════════════════════════════════════════════════════

  // ── POCIONES ─────────────────────────────────────────────────────
  ['pocion-trepar', 'Pocion de trepar', 'Consumible', 0.5, 180, 'Comun. Puedes escalar superficies dificiles sin tirada durante 1 hora. Tambien te otorga velocidad de escalada igual a tu velocidad andando.', 'DMG'],
  ['pocion-aliento-fuego', 'Pocion de aliento de fuego', 'Consumible', 0.5, 150, 'Infrecuente. Puedes usar una accion adicional para exhalar fuego en un cono de 9 m (4d6 fuego, CD 13 DES). Dura 1 hora o hasta 3 usos.', 'DMG'],
  ['pocion-amistad-animal', 'Pocion de amistad animal', 'Consumible', 0.5, 100, 'Infrecuente. Lanza encantar animal (CD 13) durante 1 hora. No requiere concentracion.', 'DMG'],
  ['pocion-crecimiento', 'Pocion de crecimiento', 'Consumible', 0.5, 100, 'Infrecuente. Lanza agrandar/reducir (efecto agrandar) durante 1d4 horas. No requiere concentracion.', 'DMG'],
  ['pocion-respirar-agua', 'Pocion de respirar bajo el agua', 'Consumible', 0.5, 180, 'Infrecuente. Puedes respirar bajo el agua durante 1 hora.', 'DMG'],
  ['pocion-veneno', 'Pocion de veneno', 'Consumible', 0.5, 100, 'Infrecuente (trampa). Parece una pocion de curacion pero inflige 3d6 veneno y envenena si fallas CD 13 CON. Detectar magia no la revela.', 'DMG'],
  ['pocion-clarividencia', 'Pocion de clarividencia', 'Consumible', 0.5, 1500, 'Rara. Lanza clarividencia durante 10 minutos. No requiere concentracion.', 'DMG'],
  ['pocion-encoger', 'Pocion de encoger', 'Consumible', 0.5, 300, 'Rara. Lanza agrandar/reducir (efecto reducir) durante 1d4 horas. No requiere concentracion.', 'DMG'],
  ['pocion-forma-gaseosa', 'Pocion de forma gaseosa', 'Consumible', 0.5, 750, 'Rara. Lanza forma gaseosa durante 1 hora. No requiere concentracion.', 'DMG'],
  ['pocion-fuerza-gigante-escarcha', 'Pocion de fuerza de gigante de escarcha', 'Consumible', 0.5, 2000, 'Rara. Fuerza se convierte en 23 durante 1 hora.', 'DMG'],
  ['pocion-fuerza-gigante-piedra', 'Pocion de fuerza de gigante de piedra', 'Consumible', 0.5, 2000, 'Rara. Fuerza se convierte en 23 durante 1 hora.', 'DMG'],
  ['pocion-vuelo', 'Pocion de vuelo', 'Consumible', 0.5, 5000, 'Muy rara. Velocidad volando de 18 m durante 1 hora. No requiere concentracion.', 'DMG'],
  ['pocion-heroismo', 'Pocion de heroismo', 'Consumible', 0.5, 180, 'Infrecuente. Ganas 10 PG temporales durante 1 hora y el efecto de heroismo.', 'DMG'],
  ['pocion-fuerza-gigante-nubes', 'Pocion de fuerza de gigante de las nubes', 'Consumible', 0.5, 10000, 'Muy rara. Fuerza se convierte en 27 durante 1 hora.', 'DMG'],
  ['pocion-invulnerabilidad', 'Pocion de invulnerabilidad', 'Consumible', 0.5, 3840, 'Rara. Resistencia a todos los tipos de dano durante 1 minuto.', 'DMG'],
  ['pocion-longevidad', 'Pocion de longevidad', 'Consumible', 0.5, 9000, 'Muy rara. Reduce tu edad real 1d6+6 anos. Cada vez que la bebes de nuevo, hay 10% de probabilidad de que aumente tu edad en su lugar.', 'DMG'],
  ['pocion-leer-mentes', 'Pocion de leer mentes', 'Consumible', 0.5, 1500, 'Rara. Lanza detectar pensamientos durante 1 hora. No requiere concentracion.', 'DMG'],
  ['pocion-vitalidad', 'Pocion de vitalidad', 'Consumible', 0.5, 960, 'Muy rara. Elimina enfermedades, venenos y efectos negativos. Maximiza dados de golpe durante 24 horas.', 'DMG'],
  ['pocion-fuerza-gigante-fuego', 'Pocion de fuerza de gigante de fuego', 'Consumible', 0.5, 5000, 'Muy rara. Fuerza se convierte en 25 durante 1 hora.', 'DMG'],
  ['pocion-fuerza-gigante-tormenta', 'Pocion de fuerza de gigante de las tormentas', 'Consumible', 0.5, 50000, 'Legendaria. Fuerza se convierte en 29 durante 1 hora.', 'DMG'],
  ['pocion-invisibilidad', 'Pocion de invisibilidad', 'Consumible', 0.5, 5000, 'Muy rara. Lanza invisibilidad durante 1 hora. No requiere concentracion.', 'DMG'],
  ['pocion-velocidad', 'Pocion de velocidad', 'Consumible', 0.5, 4000, 'Muy rara. Lanza acelerar durante 1 minuto. No requiere concentracion.', 'DMG'],

  // ── ANILLOS ──────────────────────────────────────────────────────
  ['anillo-natacion', 'Anillo de natacion', 'Equipo', 0, 1500, 'Infrecuente. Velocidad nadando de 12 m mientras lo llevas puesto.', 'DMG'],
  ['anillo-salto', 'Anillo de salto', 'Equipo', 0, 2500, 'Infrecuente. Sintonizacion. Lanza saltar a voluntad. El resultado del conjuro es triplicado.', 'DMG'],
  ['anillo-escudo-mental', 'Anillo de escudo mental', 'Equipo', 0, 6000, 'Infrecuente. Sintonizacion. Inmune a leer pensamientos, detectar mentiras y conocer alineamiento. Puedes hacerlo invisible con una accion.', 'DMG'],
  ['anillo-calidez', 'Anillo de calidez', 'Equipo', 0, 1000, 'Infrecuente. Sintonizacion. Resistencia al frio. Tus cosas no se danan por frio hasta -45ºC.', 'DMG'],
  ['anillo-caminar-aguas', 'Anillo de caminar sobre las aguas', 'Equipo', 0, 1500, 'Infrecuente. Puedes caminar sobre cualquier liquido como si fuera terreno solido.', 'DMG'],
  ['anillo-influencia-animal', 'Anillo de influencia animal', 'Equipo', 0, 4000, 'Rara. 3 cargas. Lanza encantar animal, terror (solo bestias INT 3 o menos) o hablar con los animales. Recupera 1d3 cargas al amanecer.', 'DMG'],
  ['anillo-evasion', 'Anillo de evasion', 'Equipo', 0, 5000, 'Rara. Sintonizacion. 3 cargas. Reaccion: gasta 1 carga para convertir un fallo en exito en tirada de salvacion de DES. Recupera 1d3 al amanecer.', 'DMG'],
  ['anillo-caida-pluma', 'Anillo de caida de pluma', 'Equipo', 0, 4000, 'Rara. Sintonizacion. Al caer, desciendes 18 m por asalto y no recibes dano por caida.', 'DMG'],
  ['anillo-libertad-accion', 'Anillo de libertad de accion', 'Equipo', 0, 5000, 'Rara. Sintonizacion. El terreno dificil no cuesta movimiento extra. La magia no puede reducir tu velocidad ni paralizarte o apresarte.', 'DMG'],
  ['anillo-proteccion', 'Anillo de proteccion', 'Equipo', 0, 3500, 'Rara. Sintonizacion. +1 a CA y tiradas de salvacion.', 'DMG'],
  ['anillo-resistencia', 'Anillo de resistencia', 'Equipo', 0, 6000, 'Rara. Sintonizacion. Resistencia a un tipo de dano (determinado por la gema engastada).', 'DMG'],
  ['anillo-almacenamiento-conjuros', 'Anillo de almacenamiento de conjuros', 'Equipo', 0, 24000, 'Rara. Sintonizacion. Almacena hasta 5 niveles de conjuros. Cualquiera puede guardar conjuros; el portador puede lanzarlos.', 'DMG'],
  ['anillo-vision-rayos-x', 'Anillo de vision de rayos X', 'Equipo', 0, 6000, 'Rara. Sintonizacion. Accion: ver a traves de materia hasta 9 m, 30 cm de metal bloquea. Usar mas de 1 hora continua requiere CD 15 CON o nivel de cansancio.', 'DMG'],
  ['anillo-regeneracion', 'Anillo de regeneracion', 'Equipo', 0, 12000, 'Muy raro. Sintonizacion. Recuperas 1d6 PG cada 10 minutos (si tienes al menos 1 PG). Las extremidades amputadas vuelven a crecer en 1d6+1 dias.', 'DMG'],
  ['anillo-invisibilidad', 'Anillo de invisibilidad', 'Equipo', 0, 45000, 'Legendario. Sintonizacion. Accion: volverse invisible hasta atacar, lanzar conjuro, quitarlo o usar accion adicional para ser visible.', 'DMG'],
  ['anillo-tres-deseos', 'Anillo de los tres deseos', 'Equipo', 0, 0, 'Legendario. 3 cargas. Lanza deseo. El anillo deja de ser magico al gastar la ultima carga.', 'DMG'],
  ['anillo-invocar-djinns', 'Anillo de invocar djinns', 'Equipo', 0, 0, 'Legendario. Sintonizacion. Accion: convoca a un djinn especifico durante 1 hora. Si el djinn muere, el anillo deja de ser magico.', 'DMG'],

  // ── VARITAS ──────────────────────────────────────────────────────
  ['varita-deteccion-magica', 'Varita de deteccion magica', 'Equipo', 1, 1500, 'Infrecuente. Lanza detectar magia a voluntad (sin gastar espacio de conjuro).', 'DMG'],
  ['varita-secretos', 'Varita de secretos', 'Equipo', 1, 1500, 'Infrecuente. 3 cargas. Accion: detectar puertas y trampas secretas en 9 m. Recupera 1d3 cargas al amanecer.', 'DMG'],
  ['varita-proyectiles-magicos', 'Varita de proyectiles magicos', 'Equipo', 1, 2000, 'Infrecuente. 7 cargas. Lanza proyectil magico gastando 1-3 cargas (1 misil por carga). Recupera 1d6+1 cargas al amanecer.', 'DMG'],
  ['varita-mago-guerra-1', 'Varita del mago de guerra +1', 'Equipo', 1, 12000, 'Infrecuente. Sintonizacion (lanzador). +1 a tiradas de ataque con conjuros. Accion: suprimir magias en objetos a 18 m por 1 minuto.', 'DMG'],
  ['varita-telarana', 'Varita de telarana', 'Equipo', 1, 12000, 'Infrecuente. Sintonizacion. 7 cargas. Lanza telarana (CD 15). Recupera 1d6+1 cargas al amanecer.', 'DMG'],
  ['varita-atadura', 'Varita de atadura', 'Equipo', 1, 9000, 'Rara. Sintonizacion (lanzador). 7 cargas. Lanza inmovilizar persona o inmovilizar monstruo (CD 17). Recupera 1d6+1 cargas al amanecer.', 'DMG'],
  ['varita-detectar-enemigos', 'Varita de detectar enemigos', 'Equipo', 1, 10000, 'Rara. Sintonizacion. 7 cargas. Accion (1 carga): sabes la direccion de la criatura hostil mas cercana en 18 m durante 1 minuto. Recupera 1d6+1 cargas.', 'DMG'],
  ['varita-bolas-fuego', 'Varita de bolas de fuego', 'Equipo', 1, 48000, 'Rara. Sintonizacion (lanzador). 7 cargas. Lanza bola de fuego (CD 16, 8d6). Puedes gastar cargas extra para conjuros de mas nivel. Recupera 1d6+1.', 'DMG'],
  ['varita-relampagos', 'Varita de relampagos', 'Equipo', 1, 48000, 'Rara. Sintonizacion (lanzador). 7 cargas. Lanza relampago (CD 16, 8d6). Puedes gastar cargas extra. Recupera 1d6+1 al amanecer.', 'DMG'],
  ['varita-mago-guerra-2', 'Varita del mago de guerra +2', 'Equipo', 1, 32000, 'Rara. Sintonizacion (lanzador). Como +1 pero con +2.', 'DMG'],
  ['varita-mago-guerra-3', 'Varita del mago de guerra +3', 'Equipo', 1, 65000, 'Muy rara. Sintonizacion (lanzador). Como +1 pero con +3.', 'DMG'],

  // ── ARMAS MÁGICAS ────────────────────────────────────────────────
  ['arma-mas-1', 'Arma +1', 'Equipo', 0, 1000, 'Infrecuente. +1 a tiradas de ataque y dano. (Aplicable a cualquier arma).', 'DMG'],
  ['arma-mas-2', 'Arma +2', 'Equipo', 0, 4000, 'Rara. +2 a tiradas de ataque y dano.', 'DMG'],
  ['arma-mas-3', 'Arma +3', 'Equipo', 0, 16000, 'Muy rara. +3 a tiradas de ataque y dano.', 'DMG'],
  ['arma-advertencia', 'Arma de advertencia', 'Equipo', 0, 6000, 'Infrecuente. Sintonizacion. Alerta magicamente ante el peligro. No puedes ser sorprendido y ganas ventaja en iniciativa.', 'DMG'],
  ['espada-venganza', 'Espada de la venganza', 'Equipo', 3, 0, 'Infrecuente. Sintonizacion (maldicion). +2 ataque y dano. Maldicion: no puedes separarte de ella voluntariamente. Desventaja en ataques con otras armas.', 'DMG'],
  ['jabalina-relampago', 'Jabalina del relampago', 'Equipo', 2, 1500, 'Infrecuente. Al lanzarla como arma magica, convierte en relampago (4d6 relampago, CD 13 DES, en linea de 1.5x27 m). Recargable al amanecer.', 'DMG'],
  ['maza-disruptiva', 'Maza disruptiva', 'Equipo', 4, 6000, 'Rara. Sintonizacion (clerigo o paladin). 2d6 radiante adicional contra muertos vivientes. Si bajan a 25 PG o menos, deben CD 15 SAB o huyen hasta su proximo turno.', 'DMG'],
  ['maza-castigadora', 'Maza castigadora', 'Equipo', 4, 12000, 'Rara. Sintonizacion. +1 ataque y dano. 2d6 radiante adicional contra infernales y muertos vivientes. Activa luz diurna a voluntad.', 'DMG'],
  ['tridente-comandar-peces', 'Tridente de comandar peces', 'Equipo', 4, 800, 'Infrecuente. Sintonizacion. 3 cargas. Lanza dominar bestia sobre bestias acuaticas (CD 15). Recupera 1d3 cargas al amanecer.', 'DMG'],

  // ── ARMADURAS MÁGICAS ────────────────────────────────────────────
  ['armadura-mas-1', 'Armadura +1', 'Equipo', 0, 1500, 'Rara. +1 a la CA. (Aplicable a cualquier armadura).', 'DMG'],
  ['armadura-mas-2', 'Armadura +2', 'Equipo', 0, 6000, 'Muy rara. +2 a la CA.', 'DMG'],
  ['armadura-mas-3', 'Armadura +3', 'Equipo', 0, 24000, 'Legendaria. +3 a la CA.', 'DMG'],
  ['armadura-marinero', 'Armadura de marinero', 'Equipo', 45, 1500, 'Infrecuente. Cota de malla. +1 CA. Velocidad nadando 18 m. Puedes respirar bajo el agua.', 'DMG'],
  ['armadura-mithral', 'Armadura de mithral', 'Equipo', 0, 3000, 'Infrecuente. Cualquier armadura media o pesada. No impone desventaja en Sigilo. No requiere requisito de Fuerza.', 'DMG'],
  ['armadura-adamantina', 'Armadura adamantina', 'Equipo', 0, 10000, 'Infrecuente. Cualquier armadura media o pesada. Los golpes criticos contra ti se convierten en golpes normales.', 'DMG'],
  ['armadura-resistencia', 'Armadura de resistencia', 'Equipo', 0, 12000, 'Rara. Sintonizacion. Resistencia a un tipo de dano (determinado por el DM).', 'DMG'],
  ['armadura-cuero-mas-1', 'Armadura de cuero +1', 'Equipo', 10, 4500, 'Rara. CA 12 + DES + 1.', 'DMG'],

  // ── OBJETOS MARAVILLOSOS ─────────────────────────────────────────
  ['mochila-heward', 'Mochila de carga de Heward', 'Equipo', 5, 2000, 'Rara. Siempre pesa 5 lb. Contiene 2 compartimentos pequenos (20 lb / 0.06 m3 c/u) y 1 grande (80 lb / 0.23 m3). Total: 120 lb / 0.34 m3. Al buscar un objeto, siempre aparece primero.', 'DMG'],
  ['amuleto-salud', 'Amuleto de salud', 'Equipo', 0, 8000, 'Raro. Sintonizacion. Tu puntuacion de Constitucion es 19 mientras lo llevas (sin efecto si ya es 19+).', 'DMG'],
  ['amuleto-prueba-deteccion', 'Amuleto de prueba ante la deteccion', 'Equipo', 0, 6000, 'Infrecuente. Sintonizacion. Oculto ante magia de adivinacion. No puedes ser objetivo de magia de adivinacion ni percibido por sensores magicos.', 'DMG'],
  ['amuleto-planos', 'Amuleto de los planos', 'Equipo', 0, 60000, 'Muy raro. Sintonizacion. Accion: CD 15 INT o viajas a localizacion aleatoria. Exito: lanzas desplazamiento entre planos hacia lugar conocido.', 'DMG'],
  ['alas-vuelo', 'Alas de vuelo', 'Equipo', 0, 6000, 'Rara. Sintonizacion. Capa que se convierte en alas. Velocidad volando 18 m durante 1 hora. Recarga cada 1d12 horas tras plegarse.', 'DMG'],
  ['botas-zancadas-brincos', 'Botas de zancadas y brincos', 'Equipo', 1, 4000, 'Infrecuente. Sintonizacion. Velocidad aumenta 3 m. Puedes saltar 9 m en largo o 3 m en alto de un brinco, con o sin carrerilla.', 'DMG'],
  ['botas-tierras-invernales', 'Botas de las tierras invernales', 'Equipo', 1, 1500, 'Infrecuente. Sintonizacion. Resistencia al frio. Puedes caminar sobre nieve y hielo sin tirada. No dejas rastro en nieve/hielo. Mantiene calor hasta -45ºC.', 'DMG'],
  ['botas-levitacion', 'Botas de levitacion', 'Equipo', 1, 4000, 'Rara. Sintonizacion. Accion: lanzas levitar sobre ti mismo a voluntad (sin concentracion).', 'DMG'],
  ['botas-velocidad', 'Botas de velocidad', 'Equipo', 1, 8000, 'Rara. Sintonizacion. Accion adicional: velocidad doble durante 10 minutos. Recarga cada 1d4 dias al amanecer. Requiere descanso largo tras usarlas (nivel de cansancio).', 'DMG'],
  ['brazales-arqueria', 'Brazales de arqueria', 'Equipo', 1, 1500, 'Infrecuente. Sintonizacion. +2 a dano con arcos. Competencia con arcos cortos y largos.', 'DMG'],
  ['broche-escudo', 'Broche escudo', 'Equipo', 0, 6000, 'Infrecuente. Sintonizacion. +1 CA y +1 a tiradas de salvacion (como escudo sin necesitar mano).', 'DMG'],
  ['capa-elfica', 'Capa elfica', 'Equipo', 1, 5000, 'Infrecuente. Sintonizacion. Ventaja en tiradas de Sigilo para ocultarte.', 'DMG'],
  ['capa-proteccion', 'Capa de proteccion', 'Equipo', 1, 3500, 'Infrecuente. Sintonizacion. +1 CA y +1 a tiradas de salvacion.', 'DMG'],
  ['capa-manteraya', 'Capa de la mantarraya', 'Equipo', 1, 6000, 'Infrecuente. Puedes respirar bajo el agua. Velocidad nadando 18 m. Luce como capa normal cuando no la usas en agua.', 'DMG'],
  ['capa-desplazamiento', 'Capa de desplazamiento', 'Equipo', 1, 60000, 'Rara. Sintonizacion. Pareces estar a 1.5 m de tu posicion real. Los ataques tienen desventaja contra ti. Se desactiva si recibes dano hasta tu proximo turno.', 'DMG'],
  ['capa-murcielago', 'Capa de murcielago', 'Equipo', 1, 6000, 'Rara. Sintonizacion. Accion: alas de murcielago o pajaro durante 1 hora (velocidad vuelo 12 m). Vision en la oscuridad 18 m. Lanzar polimorfar sobre ti para transformarte en murcielago.', 'DMG'],
  ['cinturon-fuerza-gigante-colinas', 'Cinturon de fuerza de gigante de las colinas', 'Equipo', 0, 7500, 'Infrecuente. Sintonizacion. Fuerza se convierte en 21 mientras lo llevas.', 'DMG'],
  ['cinturon-fuerza-gigante-piedra', 'Cinturon de fuerza de gigante de piedra/escarcha', 'Equipo', 0, 33000, 'Raro. Sintonizacion. Fuerza se convierte en 23 mientras lo llevas.', 'DMG'],
  ['cinturon-fuerza-gigante-fuego', 'Cinturon de fuerza de gigante de fuego', 'Equipo', 0, 49000, 'Raro. Sintonizacion. Fuerza se convierte en 25 mientras lo llevas.', 'DMG'],
  ['cinturon-fuerza-gigante-nubes', 'Cinturon de fuerza de gigante de las nubes', 'Equipo', 0, 101000, 'Muy raro. Sintonizacion. Fuerza se convierte en 27 mientras lo llevas.', 'DMG'],
  ['cinturon-fuerza-gigante-tormenta', 'Cinturon de fuerza de gigante de las tormentas', 'Equipo', 0, 200000, 'Legendario. Sintonizacion. Fuerza se convierte en 29 mientras lo llevas.', 'DMG'],
  ['diadema-intelecto', 'Diadema de intelecto', 'Equipo', 0, 8000, 'Infrecuente. Sintonizacion. Inteligencia se convierte en 19 mientras la llevas (sin efecto si ya es 19+).', 'DMG'],
  ['diadema-estallidos', 'Diadema de estallidos', 'Equipo', 0, 6000, 'Infrecuente. Sintonizacion. 3 cargas. Accion: trueno atronador desde ti mismo (CD 13, dano adaptable). Recupera 1d3 al amanecer.', 'DMG'],
  ['escoba-voladora', 'Escoba voladora', 'Equipo', 3, 5000, 'Infrecuente. Velocidad vuelo 15 m (hasta 90 kg) o 7.5 m (hasta 180 kg). Acude a tu llamada desde 90 m con palabra clave.', 'DMG'],
  ['guanteletes-fuerza-ogro', 'Guanteletes de fuerza de ogro', 'Equipo', 2, 8000, 'Infrecuente. Sintonizacion. Fuerza se convierte en 19 mientras los llevas (sin efecto si ya es 19+).', 'DMG'],
  ['guantes-natacion-escalada', 'Guantes de natacion y escalada', 'Equipo', 0, 2000, 'Infrecuente. Sintonizacion. Velocidad de escalada y natacion igual a velocidad andando. +5 a pruebas de Atletismo para escalar o nadar.', 'DMG'],
  ['guantes-ladron', 'Guantes de ladron', 'Equipo', 0, 2000, 'Infrecuente. Sintonizacion. +5 a Juego de manos. Abrir cerraduras o desactivar trampas a distancia (hasta 1.5 m) como si tuvieras las herramientas.', 'DMG'],
  ['sombrero-disfraz', 'Sombrero de disfraz', 'Equipo', 0, 2000, 'Infrecuente. Lanza disfrazarse sobre ti mismo a voluntad.', 'DMG'],
  ['babuchas-trepar', 'Babuchas de trepar cual aracnido', 'Equipo', 0, 6000, 'Infrecuente. Sintonizacion. Velocidad de escalada igual a andando. Puedes trepar por paredes y techos sin prueba, con manos libres.', 'DMG'],
  ['bolsa-trucos-gris', 'Bolsa de trucos (gris)', 'Equipo', 0.5, 800, 'Infrecuente. 3 cargas/dia. Saca una figura de tela que se convierte en bestia real durante 1 hora: weasel, rata, mastín, cabra o carnero (segun tirada).', 'DMG'],
  ['bolsa-trucos-rojiza', 'Bolsa de trucos (rojiza)', 'Equipo', 0.5, 800, 'Infrecuente. 3 cargas/dia. Genera: rata, pantera, weasel, lobo, toro u oso pardo (segun tirada).', 'DMG'],
  ['bolsa-trucos-marron', 'Bolsa de trucos (marron)', 'Equipo', 0.5, 800, 'Infrecuente. 3 cargas/dia. Genera: rata gigante, mastin, oso negro, gorila, lobo o elefante (segun tirada).', 'DMG'],
  ['carcaj-ehlonna', 'Carcaj de Ehlonna', 'Equipo', 2, 5000, 'Infrecuente. Sintonizacion. Almacena hasta 18 flechas, 6 jabalinas, 3 lanzas y 1 arco u objeto similar. Pesa siempre 2 lb.', 'DMG'],
  ['collar-bolas-fuego', 'Collar de bolas de fuego', 'Equipo', 1, 8000, 'Raro. Tiene 1d6+3 esferas. Arranca una y la lanzas como ataque de distancia (hasta 27 m): explota en esfera de 9 m (4d6 fuego, CD 15 DES). Puedes usar mas esferas para aumentar el dano.', 'DMG'],
  ['collar-adaptacion', 'Collar de adaptacion', 'Equipo', 0, 1500, 'Infrecuente. Sintonizacion. Puedes respirar en cualquier entorno (bajo el agua, en gas toxico, en el vacio). Inmuinidad al dano por inhalar gases daninos.', 'DMG'],
  ['collar-plegarias', 'Collar de plegarias', 'Equipo', 0, 6000, 'Infrecuente. Sintonizacion (clerigo, druida o paladin). Hasta 6 esferas de cuentas. Cada cuenta almacena un conjuro de clerigo (niveles 1-3). Al romperla, el conjuro se lanza (CD 18).', 'DMG'],
  ['perla-poder', 'Perla de poder', 'Equipo', 0, 6000, 'Infrecuente. Sintonizacion (lanzador). Accion: recupera un espacio de conjuro gastado de nivel 3 o menos. 1 vez al dia.', 'DMG'],
  ['piedra-buena-fortuna', 'Piedra de la buena fortuna', 'Equipo', 0, 4000, 'Infrecuente. Sintonizacion. +1 a tiradas de caracteristica y tiradas de salvacion mientras la llevas encima.', 'DMG'],
  ['vara-inamovible', 'Vara inamovible', 'Equipo', 2, 5000, 'Infrecuente. Boton: se vuelve magicamente fija en el espacio. Puede soportar hasta 4000 kg. Se desactiva con el boton o si se aplican 300 kg de fuerza.', 'DMG'],
  ['vara-pacto-1', 'Vara del pacto +1', 'Equipo', 2, 9000, 'Infrecuente. Sintonizacion (brujo). +1 ataque y dano. Sirve como foco arcano. Recupera 1 espacio de conjuro de brujo al amanecer.', 'DMG'],
  ['gem-resplandor', 'Gema del resplandor', 'Equipo', 0, 4000, 'Infrecuente. 50 cargas. Accion: luz diurna en esfera de 9 m o cegar a una criatura (CD 15 CON). Se destruye al gastar todas las cargas.', 'DMG'],
  ['yelmo-telepatia', 'Yelmo de telepatia', 'Equipo', 3, 8000, 'Infrecuente. Sintonizacion. Lanza detectar pensamientos a voluntad. Comunicacion telepatica hasta 9 m con criatura en rango.', 'DMG'],
  ['linterna-revelacion', 'Linterna de revelacion', 'Equipo', 2, 5000, 'Infrecuente. Ilumina 18 m de luz brillante y 18 m de tenue. Las criaturas invisibles y objetos son visibles en esa area.', 'DMG'],
  ['medallón-pensamientos', 'Medallon de los pensamientos', 'Equipo', 0, 3000, 'Infrecuente. Sintonizacion. 3 cargas. Lanza detectar pensamientos (CD 13). Recupera 1d3 cargas al amanecer.', 'DMG'],
  ['talismán-cerrar-heridas', 'Talisman de cerrar heridas', 'Equipo', 0, 2000, 'Infrecuente. Sintonizacion. Cuando lanzas un conjuro de curacion sobre ti mismo, curas 1d6 adicional.', 'DMG'],
  ['tomo-claridad-intelectual', 'Tomo de claridad intelectual', 'Equipo', 5, 0, 'Muy raro. Leer en 48 horas (6 dias): Inteligencia aumenta permanentemente en 2 (max 24). El tomo pierde su magia y la recupera en 100 anos.', 'DMG'],
  ['tomo-comprension', 'Tomo de comprension', 'Equipo', 5, 0, 'Muy raro. Leer en 48 horas: Sabiduria aumenta permanentemente en 2 (max 24). El tomo pierde su magia y la recupera en 100 anos.', 'DMG'],
  ['tomo-liderazgo-influencia', 'Tomo de liderazgo e influencia', 'Equipo', 5, 0, 'Muy raro. Leer en 48 horas: Carisma aumenta permanentemente en 2 (max 24).', 'DMG'],
  ['manual-ejercicios-corporales', 'Manual de ejercicios corporales', 'Equipo', 5, 0, 'Muy raro. Leer en 48 horas: Fuerza aumenta permanentemente en 2 (max 24).', 'DMG'],
  ['manual-salud', 'Manual de salud', 'Equipo', 5, 0, 'Muy raro. Leer en 48 horas: Constitucion aumenta permanentemente en 2 (max 24).', 'DMG'],
  ['manual-agilidad', 'Manual de agilidad', 'Equipo', 5, 0, 'Muy raro. Leer en 48 horas: Destreza aumenta permanentemente en 2 (max 24).', 'DMG'],

  // ── Comida, bebida y alojamiento (Old Boar Inn, Oakhurst) ────────
  ['cerveza-garon', 'Jarra de cerveza', 'Consumible', 1, 4, 'Cerveza simple y espumosa que sirve Garon. Lo que toma todo el pueblo.', 'PHB'],
  ['vino-barato', 'Copa de vino corriente', 'Consumible', 1, 2, 'Vino sencillo, algo agrio. Lo unico que ofrece Garon aparte de cerveza.', 'PHB'],
  ['comida-pobre', 'Plato sencillo de Garon', 'Consumible', 1, 2, 'Sopa de papas, pan duro y algo de tocino. Llena el estomago, nada mas.', 'PHB'],
  ['comida-comun', 'Estofado del Jabali Viejo', 'Consumible', 1, 3, 'El plato del dia: estofado de carne con verduras de la huerta. Decente para un pueblo como Oakhurst.', 'PHB'],
  ['habitacion-comun', 'Cama en el cuarto comun', 'Consumible', 0, 5, 'Una manta y un rincon en el cuarto compartido sobre la taberna. Ronquidos incluidos.', 'PHB'],
  ['habitacion-decente', 'Habitacion propia (Old Boar Inn)', 'Consumible', 0, 1, 'Lo mejor que ofrece Garon: una habitacion con puerta, una cama y una vela. Nada lujoso, pero privado.', 'PHB'],
];

// ══════════════════════════════════════════════════════════════════
// EQUIPO 2024 — misma lista base (coste/peso/dano no cambiaron de edicion),
// solo se le agrega la propiedad de Maestria de Arma a las armas mundanas.
// Se deriva de ITEM_DATABASE_2014 para que ambas listas nunca queden desincronizadas.
// ══════════════════════════════════════════════════════════════════
const WEAPON_MASTERY_2024 = {
  baston: "Derribar", daga: "Mellar", garrote: "Ralentizar", "garrote-grande": "Empujar",
  "hacha-mano": "Molestar", hoz: "Mellar", jabalina: "Ralentizar", lanza: "Mermar",
  "martillo-ligero": "Mellar", maza: "Mermar", "arco-corto": "Molestar", "ballesta-ligera": "Ralentizar",
  dardo: "Molestar", honda: "Ralentizar", alabarda: "Escindir", cimitarra: "Mellar",
  "espada-corta": "Molestar", "espada-larga": "Mermar", espadon: "Rozar", estoque: "Molestar",
  flagelo: "Mermar", guja: "Rozar", "hacha-dos-manos": "Escindir", "hacha-guerra": "Derribar",
  "lanza-caballeria": "Derribar", latigo: "Ralentizar", "lucero-alba": "Mermar", "martillo-guerra": "Empujar",
  "maza-dos-manos": "Derribar", pica: "Empujar", "pico-guerra": "Mermar", tridente: "Derribar",
  "arco-largo": "Ralentizar", "ballesta-mano": "Molestar", "ballesta-pesada": "Empujar", cerbatana: "Molestar",
};
const ITEM_DATABASE_2024 = ITEM_DATABASE_2014.map((entry) => {
  const mastery = WEAPON_MASTERY_2024[entry[0]];
  if (!mastery) return entry;
  const patched = [...entry];
  patched[5] = `${patched[5]} Maestria: ${mastery}.`;
  return patched;
});
// ITEM_DATABASE always points at whichever edition the ACTIVE campaign uses.
// Everywhere else in the file keeps reading/writing this one name unchanged.
let ITEM_DATABASE = ITEM_DATABASE_2014;

// Items that belong in the "Mochila" tab (Historia/Utilidad)
const MOCHILA_CATEGORIES = ["Utilidad", "Historia"];

// Display order for equipped slots
const SLOT_ORDER = [
  "body", "armor", "head", "neck", "hands", "feet", "back", "belt",
  "ring-left", "ring-right",
  "shield", "focus",
  "two-hands", "main-hand", "off-hand",
  "other"
];
// Items that belong in the main inventory tab
const ACTIVO_CATEGORIES = ["Equipo", "Consumible", "Tesoro"];


// ══════════════════════════════════════════════════════════════════
// DATOS OFICIALES DE CLASE — PHB 5e
// ══════════════════════════════════════════════════════════════════
const MASTER_PASSWORD = "0951";
const CHARACTER_PASSWORDS = {
  "arthas": "5555",       // Checo
  "miguel-angel": "1890", // Koko
  "nilux": "1001",        // Vasito
  "galahad": "4321",      // Rodrigo
  "amber": "7235",        // Cris
};
function checkPassword(characterId) {
  if (window._isDM) return Promise.resolve(true);
  const pw = CHARACTER_PASSWORDS[characterId];
  if (!pw) return Promise.resolve(true);
  return new Promise((resolve) => {
    const dlg = document.querySelector("#pin-dialog");
    document.querySelector("#pin-title").textContent = "Ingresa tu PIN";
    document.querySelector("#pin-input").value = "";
    dlg.dataset.resolve = "pending";
    dlg._resolve = resolve;
    dlg.showModal();
    dlg._charPw = pw;
    setTimeout(() => document.querySelector("#pin-input").focus(), 50);
  });
}

// Convert feet to meters in text
function piesAMetros(text) {
  return text.replace(/(\d+(?:\.\d+)?)\s*pies?/gi, (_, n) => {
    const m = Math.round(parseFloat(n) * 0.3 * 10) / 10;
    return `${m} m`;
  });
}
const WEIGHT_BY_ITEM = {
  // Armas
  "espada-ancestral": 3, "espada-larga": 3, "espada-corta": 2, espadon: 6,
  "martillo-jesucristo": 2, "martillo-guerra": 2, martillo: 3,
  lanza: 3, jabalina: 2, "hacha-mano": 2, "hacha-guerra": 4, "hacha-dos-manos": 7,
  "arco-largo": 2, "arco-corto": 2, flecha: 0.05, virotes: 0.075,
  tajo: 6, "tomahawk-enano": 2, "cuchillo-pequeno": 0.5, daga: 1,
  // Armaduras
  "cota-malla": 55, "cuero": 10, "cuero-tachonado": 13, coraza: 20,
  "armadura-placas": 65, "armadura-bandas": 55, "cota-guarnecida": 40,
  "media-armadura": 20, pieles: 45, "cota-escamas": 45,
  escudo: 6,
  // Equipo personal
  "simbolo-sagrado": 1, "carcaj-vaelor": 1, sombrero: 0.5, "collar-padre": 0.1,
  "calavera-magica": 1, "tatuaje-belfegor": 0,
  // Mochila y utilidades — pesos oficiales PHB
  mochila: 5, petate: 7, "utensilios-cocina": 8, yesquero: 1,
  antorcha: 1, racion: 2, odre: 5, "cuerda-canamo": 0.2, "cuerda-seda": 0.1,
  palanca: 5, piton: 0.25, "ropa-comun": 3, "ropa-viajero": 4, "ropa-calidad": 6,
  "herramientas-herrero": 8, "libro-edena-ruh": 0.5,
};

const initialCharacters = [
  {
    id: "arthas", name: "Arthas Menethil", player: "Checo", initials: "AM", identity: "Paladin humano variante",
    portrait: "portrait-arthas.jpg",
    appearance: "Humano alto y de porte noble. Cabello blanco ondulado, lentes finos, armadura oscura ornamentada y capa violeta. Su espada ancestral emite energia purpura.",
    story: "Caballero de una orden paladina. Sobrevivio a unas ruinas profundas al tomar una espada ancestral vinculada con una entidad silenciosa.",
    condition: "Recuperado. Fue derribado por el aliento helado de Calcryx pero resistio.",
    stats: { level: 1, hp: 12, maxHp: 12, ac: 18, initiative: 0, speed: "30 pies", proficiency: 2, passivePerception: 10 },
    attributes: { Fuerza: 14, Destreza: 10, Constitucion: 14, Inteligencia: 10, Sabiduria: 10, Carisma: 16 },
    attacks: ["Espada ancestral +4 - 1d8 + 2 cortante; efecto adicional especial", "Jabalina +4 - 1d6 + 2 perforante"],
    resources: ["Imponer las manos - 5 PG", "Sentidos divinos - 4 usos por descanso largo", "Dote - Centinela"],
    inventory: [
      ["espada-ancestral", "Espada ancestral", 1, "Equipo", "Espada larga vinculada con una entidad oscura. Inflige 1d6 de dano adicional despues de impactar, pero tambien te inflige 1d6 despues de cada descanso largo. Homebrew.", "main-hand", 3, 0],
      ["cota-malla", "Cota de malla", 1, "Equipo", "Armadura pesada. CA 16. Requiere Fuerza 13. Desventaja en Sigilo.", "armor", 55, 75],
      ["escudo", "Escudo", 1, "Equipo", "+2 CA mientras lo empunas. Requiere una mano libre.", "shield", 6, 10],
      ["jabalina", "Jabalina", 5, "Equipo", "1d6 perforante. Arrojadiza (alcance 9/36 m). Versatil (1d8).", "main-hand", 2, 0.5],
      ["simbolo-sagrado", "Simbolo sagrado", 1, "Equipo", "Amuleto sagrado. Foco para tus conjuros de paladin.", "focus", 1, 5],
      ["mochila", "Mochila", 1, "Utilidad", "Capacidad: 30 lb o 0.03 m3.", "other", 5, 2],
      ["petate", "Petate", 1, "Utilidad", "Para dormir. Necesario para descanso largo en la naturaleza.", "other", 7, 0.1],
      ["utensilios-cocina", "Utensilios de cocina", 1, "Utilidad", "Olla, platos y cubiertos basicos para cocinar.", "other", 8, 0.2],
      ["yesquero", "Yesquero", 1, "Utilidad", "Encender fuego en 1 accion (o 1 minuto si falla la prueba).", "other", 1, 0.5],
      ["antorcha", "Antorcha", 10, "Consumible", "Ilumina 6 m de luz brillante y 6 m de tenue. Dura 1 hora.", "other", 1, 0.01],
      ["racion", "Racion de viaje", 10, "Consumible", "Comida seca para un dia de viaje.", "other", 2, 0.5],
      ["odre", "Odre", 1, "Utilidad", "Contenedor de cuero. Capacidad 4 litros de liquido.", "other", 5, 0.2],
      ["cuerda-canamo", "Cuerda de canamo", 50, "Consumible", "Aguanta 1.000 lb. Se gasta con el uso. (50 pies)", "other", 0.2, 1],
      ["insignia-rango", "Insignia de rango", 1, "Historia", "Insignia militar de tu trasfondo de soldado. Recuerdo de tu servicio.", "other", 0, 0],
      ["trofeo-enemigo", "Trofeo de un enemigo caido", 1, "Historia", "Objeto tomado de un enemigo derrotado. Recuerdo de una batalla anterior.", "other", 0.5, 0],
      ["dados-hueso", "Dados de hueso", 1, "Historia", "Juego de dados de tu pasado como soldado.", "other", 0, 0.1],
      ["ropa-comun", "Ropa comun", 1, "Equipo", "Vestimenta cotidiana sencilla.", "body", 3, 0.5],
    ],
    currency: { pc: 0, pp: 0, pe: 0, po: 10, ppt: 0 },
    equipped: ["espada-ancestral", "cota-malla", "escudo"],
    recommendations: [
      ["Nivel 2: Golpe divino", "Obtendras espacios de conjuro y Golpe divino. Puedes decidir despues de impactar si gastas el espacio para aumentar el dano."],
      ["Conjuros iniciales", "Bendecir ayuda a tres aliados con ataques y salvaciones. Escudo de la fe mejora la defensa de quien este expuesto."],
      ["Juego tactico", "Centinela te permite castigar enemigos que intenten ignorarte. Procura mantenerte cerca de aliados vulnerables."],
    ],
    memories: ["Naciste en una casa noble menor y creciste bajo ideales estrictos de disciplina, honor y devocion.", "A los diecisiete anos juraste proteger al reino de horrores antiguos ocultos bajo fortalezas y ciudades enterradas.", "En una expedicion, tus companeros perdieron la razon y moriste casi por completo rodeado de criaturas. La espada del altar te pregunto si deseabas vivir.", "Regresaste como el unico sobreviviente. Tus juramentos siguen intactos, pero el vinculo con la entidad dentro del arma se alimenta con cada batalla.", "Calcryx te derribo con su aliento helado antes de que el grupo lograra llevarla viva ante Yusdrayl.", "Un critico bien puesto ayudo a bajar al sacerdote dragon fallido, aunque la criatura siguio levantandose hasta arder."],
  },
  {
    id: "miguel-angel", name: "Miguel Angel", player: "Koko", initials: "MA", identity: "Clerigo de la Guerra, enano",
    portrait: "portrait-miguel-angel.jpg",
    appearance: "Enano robusto de barba negra, lentes y sombrero marron. Lleva armadura pesada grabada, escudo y un martillo que brilla con luz dorada.",
    story: "Busca justicia contra una iglesia corrupta. Porta su martillo predilecto, un collar heredado de su padre y un sombrero que le quedaba demasiado bien como para abandonarlo.",
    condition: "Recuperado. Fue derribado por el aliento helado de Calcryx pero resistio.",
    stats: { level: 1, hp: 11, maxHp: 11, ac: 18, initiative: 1, speed: "25 pies", proficiency: 2, passivePerception: 13 },
    attributes: { Fuerza: 14, Destreza: 12, Constitucion: 15, Inteligencia: 10, Sabiduria: 16, Carisma: 8 },
    attacks: ["Martillo Jesucristo +4 - 1d8 + 2 contundente", "Lanza +4 - 1d6 + 2 perforante"],
    resources: ["Sacerdote de guerra - 3 ataques adicionales por descanso largo", "Conjuros - CD 13, ataque +5", "Espacios de nivel 1 - 2"],
    inventory: [
      ["martillo-jesucristo", "Martillo Jesucristo", 1, "Equipo", "Martillo de guerra personal de Miguel Angel. 1d8 contundente, o 1d10 a dos manos. Versatil.", "main-hand", 2, 15],
      ["lanza", "Lanza", 1, "Equipo", "1d6 perforante. Arrojadiza (alcance 6/18 m). Versatil (1d8).", "main-hand", 3, 1],
      ["cota-malla", "Cota de malla", 1, "Equipo", "Armadura pesada. CA 16. Requiere Fuerza 13. Desventaja en Sigilo.", "armor", 55, 75],
      ["escudo", "Escudo", 1, "Equipo", "Porta el simbolo de tu deidad. +2 CA mientras lo empunas.", "shield", 6, 10],
      ["simbolo-sagrado", "Simbolo sagrado", 1, "Equipo", "Amuleto sagrado. Foco para tus conjuros de clerigo.", "focus", 1, 5],
      ["sombrero", "Sombrero", 1, "Historia", "Lo encontro en la Ciudadela. Le quedaba demasiado bien como para abandonarlo.", "head", 0.5, 0],
      ["collar-padre", "Collar de su padre", 1, "Historia", "El ultimo recuerdo de su padre. Lo lleva bajo la barba.", "neck", 0.1, 0],
      ["mochila", "Mochila", 1, "Utilidad", "Capacidad: 30 lb o 0.03 m3.", "other", 5, 2],
      ["petate", "Petate", 1, "Utilidad", "Para dormir. Necesario para descanso largo.", "other", 7, 0.1],
      ["utensilios-cocina", "Utensilios de cocina", 1, "Utilidad", "Olla, platos y cubiertos basicos.", "other", 8, 0.2],
      ["yesquero", "Yesquero", 1, "Utilidad", "Encender fuego en 1 accion.", "other", 1, 0.5],
      ["antorcha", "Antorcha", 10, "Consumible", "Ilumina 6 m de luz brillante y 6 m de tenue. Dura 1 hora.", "other", 1, 0.01],
      ["racion", "Racion de viaje", 10, "Consumible", "Comida seca para un dia de viaje.", "other", 2, 0.5],
      ["odre", "Odre", 1, "Utilidad", "Contenedor de cuero. Capacidad 4 litros.", "other", 5, 0.2],
      ["cuerda-canamo", "Cuerda de canamo", 50, "Consumible", "Aguanta 1.000 lb. Se gasta con el uso. (50 pies)", "other", 0.2, 1],
      ["insignia-rango", "Insignia de rango", 1, "Historia", "Insignia militar de tu trasfondo de soldado.", "other", 0, 0],
      ["trofeo-enemigo", "Trofeo de un enemigo caido", 1, "Historia", "Objeto tomado de un enemigo derrotado.", "other", 0.5, 0],
      ["dados-hueso", "Dados de hueso", 1, "Historia", "Juego de dados de tu pasado como soldado.", "other", 0, 0.1],
      ["ropa-comun", "Ropa comun", 1, "Equipo", "Vestimenta cotidiana sencilla.", "body", 3, 0.5],
    ],
    currency: { pc: 0, pp: 0, pe: 0, po: 10, ppt: 0 },
    equipped: ["martillo-jesucristo", "cota-malla", "escudo", "sombrero", "collar-padre"],
    recommendations: [
      ["Nivel 2: Canalizar divinidad", "Obtendras Impacto guiado: tras ver tu tirada puedes sumar +10 a un ataque. Reservalo para un golpe realmente importante."],
      ["Conjuros recomendados", "Bendecir mejora al grupo. Palabra de curacion levanta a un aliado a distancia usando accion adicional. Saeta guia facilita el siguiente ataque contra el objetivo."],
      ["Economia de acciones", "Sacerdote de guerra te permite atacar como accion adicional algunas veces. No puedes usar a la vez Palabra de curacion como accion adicional."],
    ],
    memories: ["El sacerdote que te crio fue asesinado y la iglesia corrupta utilizo el crimen para culparte.", "Descubriste que esa misma institucion contrato a tu padre para un trabajo sucio y fue responsable de su muerte.", "Bajo tu barba llevas un collar, el ultimo recuerdo de tu padre. Tu escudo porta el simbolo de tu deidad como una promesa de justicia.", "Tu sombrero no es un misterio profundo: lo encontraste, se veia genial y te lo quedaste.", "Tu martillo personal se llama Jesucristo.", "Tu critico dejo aturdida a Calcryx, aunque su aliento helado te mando a 0 PG poco despues.", "Resolviste rapidamente el acertijo de la puerta dragon con la respuesta: las estrellas.", "Caiste en el pozo con espinas al seguir las huellas por el camino normal."],
  },
  {
    id: "nilux", name: "Nilux", player: "Vasito", initials: "NI", identity: "Explorador elfo de los bosques",
    portrait: "portrait-nilux.jpg",
    appearance: "Elfo de los bosques delgado, de cabello oscuro y expresion concentrada. Usa cuero oscuro, capa verde, arco largo y el Carcaj de Vaelor.",
    story: "Arquero criado entre los Edena Ruh, una troupe errante. Porta el Carcaj de Vaelor y busca escribir su propia historia.",
    condition: "Agotamiento nivel 1 por caer demasiadas veces bajo el encanto del orbe musical.",
    stats: { level: 1, hp: 10, maxHp: 10, ac: 14, initiative: 3, speed: "35 pies", proficiency: 2, passivePerception: 15 },
    attributes: { Fuerza: 9, Destreza: 17, Constitucion: 10, Inteligencia: 12, Sabiduria: 16, Carisma: 10 },
    attacks: ["Arco largo +5 - 1d8 + 3 perforante", "Espada corta +5 - 1d6 + 3 perforante"],
    resources: ["Carcaj de Vaelor - ventaja 1 vez por descanso largo; siguiente ataque con desventaja", "Percepcion pasiva - 15"],
    inventory: [
      ["arco-largo", "Arco largo", 1, "Equipo", "1d8 perforante. Municion (alcance 45/180 m). A dos manos, pesado.", "two-hands", 2, 50],
      ["flecha", "Flecha", 20, "Consumible", "Municion para arco largo o corto. 1 PO por 20.", "other", 0.05, 1],
      ["espada-corta", "Espada corta", 2, "Equipo", "1d6 perforante. Ligera, sutil.", "main-hand", 2, 10],
      ["cuero", "Armadura de cuero", 1, "Equipo", "CA 11 + mod. Destreza. Armadura ligera.", "armor", 10, 10],
      ["carcaj-vaelor", "Carcaj de Vaelor", 1, "Equipo", "Carcaj de cuero oscuro de Vaelor. Homebrew: 1 vez por descanso largo puedes obtener ventaja en un ataque; el siguiente ataque tendra desventaja.", "back", 1, 0],
      ["mochila", "Mochila", 1, "Utilidad", "Capacidad: 30 lb o 0.03 m3.", "other", 5, 2],
      ["petate", "Petate", 1, "Utilidad", "Para dormir. Necesario para descanso largo.", "other", 7, 0.1],
      ["utensilios-cocina", "Utensilios de cocina", 1, "Utilidad", "Olla, platos y cubiertos basicos.", "other", 8, 0.2],
      ["yesquero", "Yesquero", 1, "Utilidad", "Encender fuego en 1 accion.", "other", 1, 0.5],
      ["antorcha", "Antorcha", 10, "Consumible", "Ilumina 6 m de luz brillante y 6 m de tenue. Dura 1 hora.", "other", 1, 0.01],
      ["racion", "Racion de viaje", 10, "Consumible", "Comida seca para un dia de viaje.", "other", 2, 0.5],
      ["odre", "Odre", 1, "Utilidad", "Contenedor de cuero. Capacidad 4 litros.", "other", 5, 0.2],
      ["cuerda-canamo", "Cuerda de canamo", 50, "Consumible", "Aguanta 1.000 lb. Se gasta con el uso. (50 pies)", "other", 0.2, 1],
      ["libro-edena-ruh", "Libro de los Edena Ruh", 1, "Historia", "Libro con historias, cuentos infantiles y palabras de aliento de la troupe Edena Ruh en su ultima pagina.", "other", 0.5, 0],
      ["cuchillo-pequeno", "Cuchillo pequeno", 1, "Equipo", "1d4 perforante. Objeto de tu trasfondo de huerfano.", "off-hand", 0.5, 1],
      ["mapa-ciudad", "Mapa de la ciudad natal", 1, "Historia", "Mapa con lugares importantes de la ciudad donde creciste con los Edena Ruh.", "other", 0, 0],
      ["raton-mascota", "Raton como mascota", 1, "Historia", "Pequeno companero de tu trasfondo de huerfano. Lo llevas contigo.", "other", 0, 0],
      ["recuerdo-padres", "Recuerdo de tus padres", 1, "Historia", "Un objeto pequeno que conservas de tu familia biologica.", "other", 0.1, 0],
      ["ropa-comun", "Ropa comun", 1, "Equipo", "Vestimenta cotidiana sencilla.", "body", 3, 0.5],
    ],
    currency: { pc: 0, pp: 0, pe: 0, po: 10, ppt: 0 },
    equipped: ["arco-largo", "cuero", "carcaj-vaelor"],
    recommendations: [
      ["Nivel 2: estilo y conjuros", "Tiro con arco aporta +2 a tus ataques a distancia. Marca del cazador agrega dano mientras mantengas concentracion."],
      ["Posicionamiento", "Tu arco funciona mejor lejos del cuerpo a cuerpo. Busca lineas de vision antes de que empiece el combate."],
      ["Carcaj de Vaelor", "Activa la ventaja cuando un impacto importe de verdad y recuerda marcar el siguiente ataque con desventaja."],
    ],
    memories: ["Creciste entre los Edena Ruh: musicos, actores y comerciantes ambulantes que recorrian el continente de feria en feria.", "Vaelor, viejo arquero y jefe de escoltas, te enseno a disparar para sobrevivir: escuchar el bosque, moverte y no perseguir sombras.", "Vaelor te entrego su viejo carcaj de cuero oscuro. Cada corte y remiendo recuerda una noche en que alguien regreso vivo.", "Los Edena Ruh te regalaron un libro de historias con palabras de aliento en su ultima pagina cuando partiste a crear tu propia aventura.", "Tu percepcion te vuelve especialmente valioso frente a trampas.", "Encendiste el orbe musical de la sala 7 y quedaste encantado varias veces hasta que el grupo logro destruirlo.", "Terminas la sesion con agotamiento nivel 1 por el vaiven de carreras causado por el encanto."],
  },
  {
    id: "galahad", name: "Galahad", player: "Rodrigo", initials: "GA", identity: "Guerrero humano",
    portrait: "portrait-galahad.jpg",
    appearance: "Guerrero humano atletico de cabello negro largo y armadura oscura. Lleva capa roja desgastada, espada de dos manos y marcas encendidas de Belfegor en el brazo.",
    story: "Busca rescatar a su hermana Angel, raptada por el senor demonio Belfegor para drenar su energia.",
    condition: "Agotamiento nivel 1 por caer demasiadas veces bajo el encanto del orbe musical.",
    stats: { level: 1, hp: 12, maxHp: 12, ac: 16, initiative: 2, speed: "30 pies", proficiency: 2, passivePerception: 12 },
    attributes: { Fuerza: 16, Destreza: 14, Constitucion: 15, Inteligencia: 9, Sabiduria: 11, Carisma: 13 },
    attacks: ["Espadon +5 - 2d6 + 3 cortante"],
    resources: ["Tomar aliento - 1d10 + 1 PG por descanso corto o largo", "Estilo propuesto - Combate con armas grandes"],
    inventory: [
      ["espadon", "Espadon", 1, "Equipo", "2d6 cortante. A dos manos, pesada.", "two-hands", 6, 50],
      ["cota-malla", "Cota de malla", 1, "Equipo", "Armadura pesada. CA 16. Requiere Fuerza 13. Desventaja en Sigilo.", "armor", 55, 75],
      ["hacha-mano", "Hacha de mano", 2, "Equipo", "1d6 cortante. Ligera, arrojadiza (alcance 6/18 m).", "main-hand", 2, 5],
      ["tatuaje-belfegor", "Tatuaje de Belfegor", 1, "Historia", "Cicatriz quemada por la sangre de Belfegor en el brazo derecho. Homebrew: 1 vez por descanso corto duplicas movimiento o salto; el siguiente turno tu velocidad se reduce a la mitad.", "body", 0, 0],
      ["mochila", "Mochila", 1, "Utilidad", "Capacidad: 30 lb o 0.03 m3. Paquete de explorador de mazmorras.", "other", 5, 2],
      ["palanca", "Palanca", 1, "Utilidad", "+4 en pruebas de Fuerza para abrir puertas o levantar objetos.", "other", 5, 2],
      ["martillo", "Martillo", 1, "Utilidad", "Clava pitones y realiza reparaciones basicas.", "other", 3, 1],
      ["piton", "Piton", 10, "Consumible", "Clavo de hierro para asegurar cuerda o bloquear puertas.", "other", 0.25, 0.05],
      ["yesquero", "Yesquero", 1, "Utilidad", "Encender fuego en 1 accion.", "other", 1, 0.5],
      ["antorcha", "Antorcha", 10, "Consumible", "Ilumina 6 m de luz brillante y 6 m de tenue. Dura 1 hora.", "other", 1, 0.01],
      ["racion", "Racion de viaje", 10, "Consumible", "Comida seca para un dia de viaje.", "other", 2, 0.5],
      ["odre", "Odre", 1, "Utilidad", "Contenedor de cuero. Capacidad 4 litros.", "other", 5, 0.2],
      ["cuerda-canamo", "Cuerda de canamo", 50, "Consumible", "Aguanta 1.000 lb. Se gasta con el uso. (50 pies)", "other", 0.2, 1],
    ],
    currency: { pc: 0, pp: 0, pe: 0, po: 0, ppt: 0 },
    equipped: ["espadon", "cota-malla", "tatuaje-belfegor"],
    recommendations: [
      ["Nivel 2: Oleada de accion", "Una vez por descanso corto o largo podras realizar una accion adicional en tu turno. Es flexible y muy potente."],
      ["Espadon", "Combate con armas grandes permite repetir ciertos dados bajos de dano. Tu espada de dos manos ya esta confirmada."],
      ["Supervivencia", "Tomar aliento es una accion adicional: puedes curarte y aun atacar durante el mismo turno."],
    ],
    memories: ["Tras anos de entrenamiento emprendiste la busqueda de tu hermana Angel.", "Belfegor la rapto para drenar su energia, acumular poder y perseguir el dominio absoluto.", "Sabes que el rey enviara asesinos para detenerte. Piensas abrirte paso con fuerza fisica y espada hasta alcanzar tu objetivo.", "La sangre de Belfegor dejo una cicatriz quemada en tu cuerpo que altera brevemente tu movimiento o salto.", "Dejaste inconsciente a Calcryx con el pomo de tu espada, evitando matarla y permitiendo cumplir el trato con Yusdrayl.", "Tuviste la idea de quemar al sacerdote dragon fallido, lo que finalmente impidio que volviera a levantarse.", "Terminas la sesion con agotamiento nivel 1 por el orbe musical."],
  },
  {
    id: "amber", name: "Amber", player: "Cris", initials: "AB", identity: "Guerrera alta elfa",
    portrait: "portrait-amber.jpg",
    appearance: "Alta elfa pelirroja con una trenza larga, armadura de cuero reforzada y capa azul. Porta la alabarda Tajo; Skully flota cerca envuelta en fuego purpura.",
    story: "Alta elfa criada por enanos, herrera, bebedora de taberna y luchadora alegre. Porta la alabarda Tajo y una calavera reanimada.",
    condition: "Libre tras el trato con Yusdrayl. Trauma severo y acrofobia.",
    stats: { level: 1, hp: 10, maxHp: 10, ac: 14, initiative: 3, speed: "30 pies", proficiency: 2, passivePerception: 12 },
    attributes: { Fuerza: 14, Destreza: 17, Constitucion: 10, Inteligencia: 9, Sabiduria: 10, Carisma: 14 },
    attacks: ["Tajo +4 - 1d10 + 4 cortante", "Arco largo - 1d8 perforante", "Tomahawk +4 - 1d6 + 2 cortante"],
    resources: ["Tomar aliento - 1d10 + 1 PG por descanso corto o largo", "Estilo - Combate con armas grandes", "Estado - liberada por Yusdrayl tras entregar a Calcryx"],
    inventory: [
      ["tajo", "Tajo", 1, "Equipo", "Alabarda personal de Amber. 1d10 cortante. A dos manos, gran alcance, pesada.", "two-hands", 6, 20],
      ["cuero", "Armadura de cuero", 1, "Equipo", "CA 11 + mod. Destreza. Armadura ligera.", "armor", 10, 10],
      ["arco-largo", "Arco largo", 1, "Equipo", "1d8 perforante. Municion (alcance 45/180 m). A dos manos, pesado.", "back", 2, 50],
      ["flecha", "Flecha", 20, "Consumible", "Municion para arco largo o corto. 1 PO por 20.", "other", 0.05, 1],
      ["espada-larga", "Espada larga", 1, "Equipo", "1d8 cortante. Versatil (1d10 a dos manos).", "main-hand", 3, 15],
      ["calavera-magica", "Skully", 1, "Historia", "Calavera reanimada conservada tras derrotar a un gnomo nigromante. Conserva magia aunque nadie entiende bien que hace.", "belt", 1, 0],
      ["tomahawk-enano", "Tomahawk enano", 2, "Equipo", "Hachas de mano enanas regaladas por su padre Errik. 1d6 cortante. Ligera, arrojadiza (alcance 6/18 m).", "main-hand", 2, 5],
      ["mochila", "Mochila", 1, "Utilidad", "Capacidad: 30 lb o 0.03 m3. Paquete de explorador de mazmorras.", "other", 5, 2],
      ["palanca", "Palanca", 1, "Utilidad", "+4 en pruebas de Fuerza para abrir puertas o levantar objetos.", "other", 5, 2],
      ["martillo", "Martillo", 1, "Utilidad", "Clava pitones y realiza reparaciones basicas.", "other", 3, 1],
      ["piton", "Piton", 10, "Consumible", "Clavo de hierro para asegurar cuerda o bloquear puertas.", "other", 0.25, 0.05],
      ["yesquero", "Yesquero", 1, "Utilidad", "Encender fuego en 1 accion.", "other", 1, 0.5],
      ["antorcha", "Antorcha", 10, "Consumible", "Ilumina 6 m de luz brillante y 6 m de tenue. Dura 1 hora.", "other", 1, 0.01],
      ["racion", "Racion de viaje", 10, "Consumible", "Comida seca para un dia de viaje.", "other", 2, 0.5],
      ["odre", "Odre", 1, "Utilidad", "Contenedor de cuero. Capacidad 4 litros.", "other", 5, 0.2],
      ["cuerda-canamo", "Cuerda de canamo", 50, "Consumible", "Aguanta 1.000 lb. Se gasta con el uso. (50 pies)", "other", 0.2, 1],
      ["herramientas-herrero", "Herramientas de herrero", 1, "Historia", "Herramientas de artesano para trabajar metal. Las de Amber son enanas, herencia de Regrus.", "other", 8, 20],
      ["carta-gremio", "Carta de presentacion del gremio", 1, "Historia", "Documento de tu trasfondo de artesana gremial. Acredita tu oficio de herrera.", "other", 0, 0],
      ["ropa-viajero", "Ropa de viajero", 1, "Equipo", "Ropa resistente y comoda para el camino.", "body", 4, 2],
    ],
    currency: { pc: 0, pp: 0, pe: 0, po: 15, ppt: 0 },
    equipped: ["tajo", "cuero", "calavera-magica"],
    recommendations: [
      ["Equipo versatil", "Tajo aprovecha Combate con armas grandes. Conserva el arco para situaciones donde acercarte resulte peligroso."],
      ["Nivel 2: Oleada de accion", "Como guerrera obtendras una accion adicional una vez por descanso corto o largo."],
    ],
    memories: ["Errik y Regrus te encontraron cuando eras una bebe elfa cubierta de sangre y te criaron como su hija en un reino enano bajo la montana.", "Regrus te enseno forja y metalurgia. Errik te enseno a luchar con muchas armas, especialmente con tu alabarda Tajo.", "Aunque eres una alta elfa, creciste entre costumbres enanas: hablas comun, enano y orco, disfrutas las tabernas y aceptas desafios de bebida.", "En una aventura derrotaste a un gnomo nigromante lanzandole uno de tus tomahawks. Conservaste como broma una calavera reanimada cuya magia nunca desaparecio.", "Yusdrayl te libero cuando el grupo regreso con Calcryx viva.", "Jot te sorprendio en las salas draconicas antes de escapar invisible y convertido en murcielago.", "La acrofobia es una parte importante de tu personaje."],
  },
];

const retiredItems = {
  arthas: ["espada-larga", "po", "insignia-rango", "trofeo-enemigo", "dados-hueso"],
  "miguel-angel": ["pocion-curacion", "po"],
  nilux: ["po"],
  galahad: ["po"],
  amber: ["po"],
};

// ══════════════════════════════════════════════════════════════════
// SEGUNDA CAMPANA — jugador solo, guardado solo en este navegador
// (sin Firestore, sin DM: activeCampaignId controla cual set de datos usa toda la app)
// ══════════════════════════════════════════════════════════════════
const ACTIVE_CAMPAIGN_KEY = "active-campaign-id";
const LOCAL_CAMPAIGN_STORAGE_KEY = "otra-campana-jugador-v1";
const LOCAL_CAMPAIGN_NAME = "Tyranny of Dragons";
let activeCampaignId = localStorage.getItem(ACTIVE_CAMPAIGN_KEY) || "main";
if (activeCampaignId !== "main") ITEM_DATABASE = ITEM_DATABASE_2024; // usa la base 2024 si arrancamos ya en esa campana

const otraCampanaCharacters = [
  {
    id: "lost", name: "LOST", player: "Matto", initials: "LO", identity: "Picaro humano",
    portrait: "https://nivel20.com/images/4519374/medium-1c4a0e2ca3f1b897359129bf4b2eaa364b96f65a.png",
    appearance: "1,80 m de altura. Cabello oscuro, siempre despeinado. Ojos rojos, imposibles de disimular sin magia. Casi siempre lleva la parte baja del rostro cubierta con un panuelo o mascara oscura.",
    story: "Nombre real Kai Prideseek, de una casa noble que ardio en una sola generacion cuando ninguna casa antigua acudio a defenderla. Sin su familia ni los lentes magicos que ocultaban sus ojos de pacto demoniaco, un ex-espia tiefling llamado Mordai Renner lo encontro y entreno en sigilo y engano. Hoy nadie lo llama Kai: viaja con un grupo de aventureros, no por heroismo, sino porque por ahora es lo que mas le conviene.",
    condition: "Sin condiciones actuales.",
    // ── Datos extendidos para la Ficha completa (solo LOST los usa) ──
    alignment: "Caotico neutral",
    age: 25,
    languages: ["Comun", "Draconico", "Elfo", "Lenguaje de senas", "Jerga de ladrones"],
    backgroundName: "Charlatan",
    backgroundText: "En cuanto tuviste edad suficiente para pedir una pinta, no tardaste en apropiarte de un taburete en cada taberna en 10 km a la redonda del lugar en que naciste. Mientras recorrias bares y antros, aprendiste a aprovecharte de los desafortunados que se dejaban colar alguna mentira reconfortante o dos, como una pocion falsa o un arbol genealogico falsificado. De ahi vienen tu Engano y tu Juego de Manos: anos de estafas pequenas antes de convertirte en algo mas peligroso.",
    storyLong: [
      { title: "La casa que ardio en una generacion", text: "La Casa Prideseek no tenia siglos de linaje detras, ni tapices bordados con hazanas de tatarabuelos, ni un escudo pulido por generaciones de tradicion. Tenia algo mas reciente y, para las viejas familias del reino, mucho mas ofensivo: sangre ganada en el campo de batalla. El padre de Kai habia levantado el nombre Prideseek de la nada, a punta de victorias militares que ninguna casa antigua pudo igualar ni ignorar. Lo nombraron noble porque no tuvieron mas remedio. Nunca los aceptaron. Cuando las tropas enemigas rodearon las tierras Prideseek, ningun aliado noble movio un dedo. Kai, todavia joven, vio caer todo lo que su familia habia construido en una sola generacion, y lo vio caer solo." },
      { title: "Los ojos que no podia esconder", text: "Ademas de su familia, esa noche Kai perdio los lentes magicos que durante anos habian mantenido sus ojos de un color marron corriente. Sin ellos volvio el rojo: herencia de un antepasado lejano que, segun la leyenda familiar, habia pactado con algo demoniaco. La marca lo encontro justo cuando ya no tenia magia, familia ni nombre para protegerlo de lo que esos ojos provocaban en cualquiera que los viera." },
      { title: "Mordai \"Silence\" Renner", text: "Un tiefling ex-espia lo encontro escondiendose en un callejon. Mordai no lo entreno por lastima, sino porque vio potencial: un noble caido, entrenado desde la cuna en liderazgo y presencia, con unos ojos que ya de por si eran una mascara perfecta si sabias usarlos bien. Mordai era mudo, secuela de su epoca como espia, y se comunicaba por senas: de el aprendio LOST el lenguaje de senas, mucho antes que cualquier tecnica de sigilo o engano. Los anos que siguieron fueron sigilo, engano, y aprender que la identidad no es fija: es una herramienta, tan afilada como cualquier daga." },
      { title: "Lo que se quebro", text: "En algun punto del entrenamiento, Kai llego a una conclusion fria que hoy lo define: si el mundo se destruye a si mismo con tanta facilidad, tal vez no merece ser salvado. Tal vez lo unico honesto que queda es dejarlo arder, y sobrevivir a los pedazos." },
      { title: "Quien es LOST hoy", text: "Nadie lo llama Kai, ni siquiera el. \"LOST\" empezo como un apodo cualquiera y se convirtio en la unica identidad que todavia se sostiene en pie. No busca danar a nadie por placer, pero tampoco carga con culpa si otros sufren las consecuencias de sus propias decisiones. Viaja con este grupo por conveniencia (proteccion, recursos) y quizas, en el fondo, por la posibilidad de encontrar respuestas sobre la sangre que corre por sus venas." },
    ],
    traits: [
      { group: "Humano", name: "Diestro", text: "Ganas competencia en una habilidad de tu eleccion. En LOST esto ya esta contado dentro de su lista de habilidades." },
      { group: "Humano", name: "Ingenioso", text: "Al terminar un descanso largo obtienes 1 uso de Inspiracion heroica. Puedes gastarla para darte ventaja en una tirada de ataque, habilidad o salvacion, en el momento en que mas te convenga." },
      { group: "Humano", name: "Versatil", text: "Obtienes una dote de origen adicional a tu eleccion, ademas de la que ya te da tu trasfondo. LOST eligio Afortunado." },
      { group: "Picaro", name: "Ataque furtivo", text: "Una vez por turno, cuando aciertes un ataque con un arma sutil o a distancia, puedes sumar 1d6 de dano extra si tuviste ventaja en esa tirada, o si al menos un aliado tuyo esta a 1.5 m del objetivo (no hace falta ventaja en ese caso)." },
      { group: "Picaro", name: "Jerga de ladrones", text: "Conoces la jerga secreta de los bajos fondos y un idioma adicional a tu eleccion (LOST tomo Draconico y Elfo)." },
      { group: "Picaro", name: "Maestria con armas", text: "Puedes usar la propiedad de Maestria de dos tipos de arma con los que tengas competencia. LOST eligio Espada corta (Molestar) y Daga (Mellar); tras un descanso largo puede cambiar esta eleccion si quiere." },
      { group: "Dote", name: "Afortunado", text: "Tienes 2 puntos de suerte (igual a tu bonif. de competencia). Gasta 1 para darte ventaja en una tirada tuya, o 1 para imponer desventaja a un enemigo que te ataque. Se recuperan tras un descanso largo." },
      { group: "Dote", name: "Habilidoso", text: "Ganas competencia en 3 habilidades u herramientas adicionales a tu eleccion." },
    ],
    savingThrows: { Fuerza: -1, Destreza: 5, Constitucion: 0, Inteligencia: 3, Sabiduria: 1, Carisma: 2 },
    skills: [
      { name: "Acrobacias", stat: "Des", mod: 5, text: "Mantener el equilibrio, caer de pie, escapar de un agarre con movimiento." },
      { name: "Atletismo", stat: "Fue", mod: -1, text: "Trepar, nadar o forcejear cuerpo a cuerpo. El punto flaco de LOST." },
      { name: "Conocimiento arcano", stat: "Int", mod: 1, text: "Reconocer magia, hechizos y objetos magicos." },
      { name: "Engano", stat: "Car", mod: 6, text: "Mentir de forma convincente, actuar un papel o fingir intenciones. Su habilidad mas fuerte." },
      { name: "Historia", stat: "Int", mod: 1, text: "Recordar datos sobre el pasado, reinos y guerras." },
      { name: "Interpretacion", stat: "Car", mod: 4, text: "Actuar, cantar o entretener a un publico." },
      { name: "Intimidacion", stat: "Car", mod: 4, text: "Presionar a alguien con amenazas o presencia." },
      { name: "Investigacion", stat: "Int", mod: 1, text: "Buscar pistas y atar cabos a partir de evidencia." },
      { name: "Juego de Manos", stat: "Des", mod: 5, text: "Robar bolsillos, esconder objetos, trucos de manos." },
      { name: "Medicina", stat: "Sab", mod: 1, text: "Estabilizar heridos y diagnosticar dolencias." },
      { name: "Naturaleza", stat: "Int", mod: 1, text: "Reconocer flora, fauna y terreno." },
      { name: "Percepcion", stat: "Sab", mod: 3, text: "Notar detalles a simple vista o al escuchar. Percepcion pasiva: 13." },
      { name: "Perspicacia", stat: "Sab", mod: 3, text: "Detectar mentiras e intenciones ajenas." },
      { name: "Persuasion", stat: "Car", mod: 4, text: "Convencer a alguien con buenos modos o argumentos honestos." },
      { name: "Religion", stat: "Int", mod: 1, text: "Conocer deidades, ritos y doctrinas." },
      { name: "Sigilo", stat: "Des", mod: 7, text: "Moverte sin ser visto ni oido. Su habilidad mas alta." },
      { name: "Supervivencia", stat: "Sab", mod: 1, text: "Rastrear, orientarte y sobrevivir a la intemperie." },
      { name: "Trato con Animales", stat: "Sab", mod: 1, text: "Calmar o manejar animales." },
    ],
    combatActions: [
      { title: "Espada corta (mano principal)", text: "+5 para impactar. 1d6 + 3 perforante (2d6 + 3 en critico). Ligera y sutil: puedes usar Destreza. Maestria Molestar: si golpeas, tienes ventaja en tu siguiente ataque contra ese mismo objetivo." },
      { title: "Daga (mano secundaria)", text: "+5 para impactar. 1d4 + 3 perforante (2d4 + 3 en critico). Ligera, sutil y arrojadiza (alcance 6/18 m). Maestria Mellar: al hacer el ataque extra de arma ligera, puedes hacerlo como parte de la accion de Atacar en vez de como accion adicional." },
      { title: "Ataque furtivo (1d6)", text: "Una vez por turno, si impactas con la espada corta o la daga y tuviste ventaja (o un aliado esta a 1.5 m del objetivo), suma 1d6 de dano extra." },
      { title: "Puntos de suerte (Afortunado)", text: "Tienes 2. Gasta 1 para darte ventaja en una tirada tuya (ataque, habilidad o salvacion) antes de ver el resultado, o para imponer desventaja a un enemigo que te ataca. Se recuperan en un descanso largo." },
      { title: "Inspiracion heroica", text: "1 uso tras cada descanso largo. Gastala para darte ventaja en cualquier tirada tuya." },
      { title: "Guia rapida de turno", text: "1) Muevete hasta 9 metros. 2) Ataca con la espada corta (accion). 3) Si es ligera y quieres, ataca tambien con la daga (accion adicional, sin sumar tu modificador al dano salvo que sea negativo). 4) Si impactaste con ventaja o un aliado esta pegado al objetivo, suma el Ataque furtivo una sola vez en el turno. 5) Si algo sale mal, considera gastar un punto de suerte." },
    ],
    photos: [],
    sessionLog: [],
    // Progresion 2024 de Picaro (nivel 1-15), con la subclase Asesino elegida en nivel 3.
    // subclassAtLevel indica desde que nivel aplican los rasgos de subclase marcados como "subclass: true".
    subclassName: "Asesino",
    subclassFromLevel: 3,
    classProgression: [
      { level: 1, prof: 2, sneak: "1d6", features: [
        { name: "Pericia", text: "Duplicas tu bono de competencia en 2 habilidades elegidas (LOST: Sigilo y Juego de Manos)." },
        { name: "Ataque furtivo", text: "1d6 de dano extra, una vez por turno, en las condiciones ya vistas en Rasgos." },
        { name: "Jerga de ladrones", text: "Conoces la jerga de ladrones y un idioma extra." },
        { name: "Maestria con armas", text: "Puedes usar la maestria de 2 tipos de arma (LOST: espada corta y daga)." },
      ]},
      { level: 2, prof: 2, sneak: "1d6", features: [
        { name: "Accion astuta", text: "Como accion adicional puedes Correr, Retirarte o Esconderte. Te vuelve mucho mas movil en combate." },
      ]},
      { level: 3, prof: 2, sneak: "2d6", subclass: true, features: [
        { name: "Subclase: Asesino", text: "Eliges tu especializacion de Picaro. Desde aqui, cada nivel marcado con 'Asesino' abajo se suma automaticamente." },
        { name: "Puntero certero", text: "Accion adicional: ventaja en tu proximo ataque si no te moviste este turno (tu velocidad baja a 0 el resto del turno)." },
        { name: "Asesinar (Asesino)", text: "Ventaja en tiradas de iniciativa. En el primer asalto de cada combate tienes ventaja contra cualquiera que no haya actuado todavia, y si tu Ataque furtivo golpea ese asalto, sumas dano extra igual a tu nivel de Picaro." },
        { name: "Herramientas de asesino (Asesino)", text: "Ganas un kit de disfraz y un kit de venenos, con competencia en ambos." },
      ]},
      { level: 4, prof: 2, sneak: "2d6", features: [
        { name: "Mejora de caracteristica", text: "Subes 2 puntos de caracteristica (o los repartes en 2 caracteristicas), o tomas una dote. Se repite en 8, 10 y 12." },
      ]},
      { level: 5, prof: 3, sneak: "3d6", features: [
        { name: "Golpe astuto", text: "Puedes sacrificar dados de Ataque furtivo para envenenar al objetivo (CD Constitucion), hacerlo caer (CD Destreza) o alejarte sin provocar ataque de oportunidad." },
        { name: "Esquiva asombrosa", text: "Reaccion: reduces a la mitad el dano de un ataque que te acierte (que puedas ver)." },
      ]},
      { level: 6, prof: 3, sneak: "3d6", features: [
        { name: "Pericia (otra vez)", text: "Duplicas el bono de competencia en 2 habilidades mas de tu eleccion." },
      ]},
      { level: 7, prof: 3, sneak: "4d6", features: [
        { name: "Evasion", text: "En salvaciones de Destreza para mitad de dano: si salvas, no recibes nada; si fallas, solo la mitad." },
        { name: "Talento fiable", text: "En pruebas de habilidad u herramienta donde tengas competencia, un resultado de 9 o menos en el d20 cuenta como 10." },
      ]},
      { level: 8, prof: 3, sneak: "4d6", features: [
        { name: "Mejora de caracteristica", text: "Otra mejora de caracteristica o dote." },
      ]},
      { level: 9, prof: 4, sneak: "5d6", subclass: true, features: [
        { name: "Pericia en infiltracion (Asesino)", text: "Mimica magistral: imitas el habla o la letra de alguien tras estudiarlo 1 hora. Punteria movil: Puntero certero ya no te deja a velocidad 0." },
      ]},
      { level: 10, prof: 4, sneak: "5d6", features: [
        { name: "Mejora de caracteristica", text: "Otra mejora de caracteristica o dote." },
      ]},
      { level: 11, prof: 4, sneak: "6d6", features: [
        { name: "Golpe astuto mejorado", text: "Puedes aplicar hasta 2 efectos de Golpe astuto a la vez en el mismo Ataque furtivo." },
      ]},
      { level: 12, prof: 4, sneak: "6d6", features: [
        { name: "Mejora de caracteristica", text: "Otra mejora de caracteristica o dote." },
      ]},
      { level: 13, prof: 5, sneak: "7d6", subclass: true, features: [
        { name: "Envenenar armas (Asesino)", text: "Cuando uses el efecto Veneno de tu Golpe astuto, el objetivo tambien recibe 2d6 de dano de veneno adicional que ignora resistencia." },
      ]},
      { level: 14, prof: 5, sneak: "7d6", features: [
        { name: "Golpes traicioneros", text: "Nuevas opciones de Golpe astuto: Aturdir (limita sus acciones), Dejar inconsciente, o Cegar al objetivo." },
      ]},
      { level: 15, prof: 5, sneak: "8d6", features: [
        { name: "Mente escurridiza", text: "Ganas competencia en las tiradas de salvacion de Sabiduria y Carisma." },
      ]},
    ],
    stats: { level: 1, hp: 8, maxHp: 8, ac: 14, initiative: 3, speed: "9 metros", proficiency: 2, passivePerception: 13 },
    attributes: { Fuerza: 8, Destreza: 17, Constitucion: 10, Inteligencia: 12, Sabiduria: 13, Carisma: 15 },
    attacks: ["Espada corta +5 - 1d6 + 3 perforante", "Daga +5 - 1d4 + 3 perforante"],
    resources: ["Ataque furtivo - 1d6 dano adicional, una vez por turno", "Puntos de suerte - 2 (dote Afortunado)", "Inspiracion heroica - 1 uso tras descanso largo (rasgo humano)"],
    // Equipo inicial segun PHB 2024: Picaro (opcion A) + trasfondo Charlatan (opcion A).
    inventory: [
      ["espada-corta", "Espada corta", 1, "Equipo", "1d6 perforante. Ligera, sutil. Maestria: Molestar (ventaja en el siguiente ataque contra el mismo objetivo).", "main-hand", 2, 10],
      ["daga", "Daga", 1, "Equipo", "1d4 perforante. Arrojadiza (alcance 6/18 m), ligera, sutil. Maestria: Mellar.", "off-hand", 1, 2],
      ["daga-repuesto", "Daga (de repuesto)", 1, "Equipo", "1d4 perforante. Arrojadiza (alcance 6/18 m), ligera, sutil. Maestria: Mellar. Una segunda daga sin equipar, guardada como repuesto.", "off-hand", 1, 2],
      ["armadura-cuero", "Armadura de cuero", 1, "Equipo", "CA 11 + Des. Ligera.", "armor", 10, 10],
      ["arco-corto", "Arco corto", 1, "Equipo", "1d6 perforante. Municion (24/96 m), a dos manos.", "two-hands", 2, 25],
      ["aljaba", "Aljaba", 1, "Utilidad", "Contiene hasta 20 flechas.", "back", 1, 1],
      ["flechas", "Flechas (20)", 1, "Consumible", "Municion para arco corto o largo. 1 PO por 20.", "other", 0.05, 1],
      ["herr-ladron", "Herramientas de ladron", 1, "Utilidad", "Ganzuas y herramientas para cerraduras y trampas.", "other", 1, 25],
      ["mochila", "Mochila", 1, "Utilidad", "Capacidad: 30 lb o 0.03 m3.", "other", 5, 2],
      ["cuerda-canamo", "Cuerda de canamo (50 pies)", 1, "Consumible", "Aguanta 1.000 lb. Se gasta con el uso.", "other", 0.2, 1],
      ["campana", "Campana", 1, "Utilidad", "Campana simple de metal.", "other", 0, 1],
      ["vela", "Vela", 5, "Consumible", "Luz tenue 1.5 m. Dura 1 hora.", "other", 0, 0.01],
      ["palanca", "Palanca", 1, "Utilidad", "+4 en pruebas de Fuerza para abrir puertas o levantar objetos.", "other", 5, 2],
      ["martillo", "Martillo", 1, "Utilidad", "Clava pitones y realiza reparaciones basicas.", "other", 3, 1],
      ["piton", "Piton", 10, "Consumible", "Clavo de hierro para asegurar cuerda.", "other", 0.25, 0.05],
      ["linterna-sorda", "Linterna sorda", 1, "Utilidad", "Esfera de 6 m de luz brillante y 6 m de tenue. 6 horas por frasco de aceite.", "other", 2, 5],
      ["aceite-frasco", "Aceite (frasco)", 2, "Consumible", "Inflige 5 de fuego adicional si el objetivo recibe dano de fuego en 1 minuto. Cubre 5 pies cuadrados.", "other", 1, 0.1],
      ["raciones", "Raciones (1 dia)", 5, "Consumible", "Comida seca para un dia de viaje.", "other", 2, 0.5],
      ["yesquero", "Yesquero", 1, "Utilidad", "Encender fuego en 1 accion (o 1 min si falla).", "other", 1, 0.5],
      ["odre", "Odre", 1, "Utilidad", "Capacidad: 4 litros.", "other", 5, 0.2],
      ["kit-falsificacion", "Kit de falsificacion", 1, "Utilidad", "Herramienta del trasfondo Charlatan. CD 15 para imitar la letra de otra persona (10 palabras o menos), CD 20 para duplicar un sello de cera.", "other", 5, 15],
      ["ropas-disfraz", "Ropas de disfraz", 1, "Equipo", "Ropa variada para crear disfraces.", "other", 3, 1],
      ["ropa-calidad", "Ropa de calidad", 1, "Equipo", "Vestimenta elegante y refinada. Sirve para presentarte en circulos altos o hacerte pasar por alguien de una clase social mas alta.", "body", 6, 15],
    ],
    currency: { pc: 0, pp: 0, pe: 0, po: 23, ppt: 0 },
    equipped: ["espada-corta", "daga", "armadura-cuero"],
    recommendations: [],
    memories: [
      "La Casa Prideseek se gano la nobleza en el campo de batalla, y las casas antiguas nunca se lo perdonaron.",
      "Perdio a su familia y los lentes magicos que ocultaban sus ojos la misma noche: sin ellos, su marca de pacto demoniaco quedo a la vista de todos.",
      "El ex-espia Mordai Renner lo encontro escondiendose y lo entreno en sigilo y engano durante anos.",
      "Hoy responde solo a 'LOST'. Viaja con un grupo de aventureros por conveniencia, no por ideales.",
    ],
  },
];

function loadLocalCampaignState() {
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_CAMPAIGN_STORAGE_KEY));
    if (saved?.characters?.length) return mergeLocalCampaignState(saved);
  } catch { /* fall through to a fresh template below */ }
  return { characters: clone(otraCampanaCharacters), activity: {} };
}
// Backfills any new template fields (equipo nuevo, ficha extendida, etc.) onto una
// campana local ya guardada, sin tocar lo que el jugador ya tiene o ya edito.
function mergeLocalCampaignState(saved) {
  saved.characters = otraCampanaCharacters.map((template) => {
    const stored = saved.characters.find((c) => c.id === template.id);
    if (!stored) return clone(template);
    const merged = { ...clone(template), ...stored };
    const storedIds = new Set((stored.inventory || []).map((i) => i[0]));
    const missingItems = (template.inventory || []).filter((i) => !storedIds.has(i[0])).map((i) => clone(i));
    merged.inventory = [...(stored.inventory || []), ...missingItems];
    merged.equipped = stored.equipped || template.equipped;
    merged.currency = stored.currency || template.currency;
    merged.photos = stored.photos || [];
    merged.sessionLog = stored.sessionLog || [];
    // Migracion puntual: antes la daga de repuesto se guardaba como qty 2 en el mismo id
    // "daga" (marcando todo el stack como equipado, lo cual no tiene sentido). Si una
    // partida vieja todavia trae eso, la recortamos a 1 ahora que el repuesto es su propio item.
    const dagaEntry = merged.inventory.find((i) => i[0] === "daga");
    if (dagaEntry && dagaEntry[2] > 1) dagaEntry[2] = 1;
    return merged;
  });
  return saved;
}
function saveLocalCampaignState() {
  localStorage.setItem(LOCAL_CAMPAIGN_STORAGE_KEY, JSON.stringify(state));
}
// True when the current session should have DM-level item/currency controls:
// either an actual DM in the main campaign, or anyone at all in a solo local campaign.
function hasDMPowers() { return window._isDM || activeCampaignId !== "main"; }

let state = loadStateSync();
let activeCharacterId = null;
let toastTimeout;

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function loadStateSync() {
  if (activeCampaignId !== "main") return loadLocalCampaignState();
  // Load from localStorage synchronously as initial state
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return mergeRemoteState(saved);
  } catch {
    return { characters: clone(initialCharacters), activity: {} };
  }
}
function migrateCondition(characterId, storedCondition, currentCondition) {
  const oldConditions = {
    arthas: ["Cubierto de sangre: -2 Persuasion, +3 Intimidacion."],
    "miguel-angel": ["Mareado: -3 Percepcion. Cubierto de sangre."],
    nilux: ["Sin penalizaciones actuales."],
    galahad: ["Mareado, cubierto de sangre y con olor putrefacto."],
    amber: ["Retenida por Yusdrayl. Trauma severo y acrofobia."],
  };
  if (!storedCondition || (oldConditions[characterId] || []).includes(storedCondition)) return currentCondition;
  return storedCondition;
}
function mergeCurrency(initialCurrency, stored) {
  const currency = { ...EMPTY_CURRENCY, ...initialCurrency, ...stored.currency };
  const legacyGold = (stored.inventory || []).find(([id]) => id === "po");
  if (!stored.currency && legacyGold) currency.po = legacyGold[2];
  return currency;
}
function equipmentSlot(item) { return SLOT_BY_ITEM[item[0]] || item[5] || "other"; }
function itemWeight(item) { return item[6] ?? WEIGHT_BY_ITEM[item[0]] ?? 0; }
function carriedWeight(currentCharacter) {
  const equipmentWeight = currentCharacter.inventory.reduce((total, item) => total + itemWeight(item) * item[2], 0);
  const coinCount = Object.values(currentCharacter.currency || EMPTY_CURRENCY).reduce((total, value) => total + value, 0);
  return equipmentWeight + coinCount / 50;
}
function conflictingSlots(slot) {
  if (slot === "two-hands") return ["two-hands", "main-hand", "off-hand", "shield"];
  if (slot === "main-hand") return ["two-hands", "main-hand"];
  if (slot === "off-hand") return ["two-hands", "off-hand", "shield"];
  if (slot === "shield") return ["two-hands", "off-hand", "shield"];
  if (slot === "other") return [];
  return [slot];
}
function normalizeEquipped(equipped, inventory = []) {
  const normalized = [];
  equipped.forEach((id) => {
    const item = inventory.find(([itemId]) => itemId === id);
    if (!item) return;
    const conflicts = conflictingSlots(equipmentSlot(item));
    const withoutConflicts = normalized.filter((equippedId) => {
      const equippedItem = inventory.find(([itemId]) => itemId === equippedId);
      return !equippedItem || !conflicts.includes(equipmentSlot(equippedItem));
    });
    normalized.length = 0;
    normalized.push(...withoutConflicts, id);
  });
  return [...new Set(normalized)];
}
function fixStoredSlots(inventory) {
  // Fix any items with wrong slots saved in Firestore
  return inventory.map(item => {
    const officialSlot = SLOT_BY_ITEM[item[0]];
    if (officialSlot && item[5] && item[5] !== officialSlot) {
      const fixed = [...item];
      fixed[5] = officialSlot;
      return fixed;
    }
    return item;
  });
}

function mergeInventory(characterId, initialInventory, storedInventory) {
  const fixedStored = fixStoredSlots(storedInventory);
  const storedById = new Map(fixedStored.map((item) => [item[0], item]));
  return [
    ...initialInventory.map((item) => {
      const stored = storedById.get(item[0]);
      if (!stored) return clone(item);
      // Take quantity and value from stored, everything else from initial (so weight/slot/desc always up to date)
      return [
        item[0],           // id
        item[1],           // name (official)
        stored[2],         // quantity (player-controlled)
        item[3],           // category (official)
        item[4],           // description (official)
        item[5] ?? stored[5] ?? "",    // slot (official)
        item[6] ?? stored[6] ?? 0,    // weight (official)
        stored[7] ?? item[7] ?? 0,    // value (player can edit, fallback to official)
      ];
    }),
    ...fixedStored.filter((item) => !initialInventory.some((initial) => initial[0] === item[0]) && !(retiredItems[characterId] || []).includes(item[0])),
  ];
}
// saveState defined above with Firebase support
function character() { return state.characters.find((item) => item.id === activeCharacterId); }
function escapeHtml(value = "") {
  const element = document.createElement("div");
  element.textContent = String(value);
  return element.innerHTML;
}
function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove("show"), 2400);
}
function syncDMNav() {
  // Shows the "Panel DM" nav button only in the main campaign, once authenticated as DM.
  // The DM role does not exist in a solo local campaign, so it never appears there.
  document.querySelectorAll(".dm-nav-btn").forEach(btn => btn.classList.toggle("hidden", activeCampaignId !== "main" || !window._isDM));
}
function showView(viewId) {
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === viewId));
  const isHome = viewId === "home-view";
  const isCharView = viewId === "character-view";
  document.querySelector("#back-button").classList.toggle("hidden", isHome);
  syncDMNav();
  // Highlight active topbar nav btn
  document.querySelectorAll(".topbar-nav-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.go === viewId);
  });
  // Highlight active bottom nav btn
  document.querySelectorAll(".bottom-nav-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.go === viewId);
  });
  // Show/hide topbar nav and bottom nav (hide when inside a character)
  const topbarNav = document.querySelector("#topbar-nav");
  const bottomNav = document.querySelector("#bottom-nav");
  if (topbarNav) topbarNav.classList.toggle("hidden", isCharView);
  if (bottomNav) bottomNav.classList.toggle("hidden", isCharView);
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (viewId === "dm-view") { renderDMPanel(); renderDMTradePanel(); }
}
function renderShopIndicator() {
  const existing = document.querySelector("#shop-indicator");
  if (existing) existing.remove();
  if (!shopState.openShops?.length) return;
  const indicator = document.createElement("div");
  indicator.id = "shop-indicator";
  indicator.className = "shop-indicator";
  const openShopNames = (shopState.openShops || []).map(id => SHOP_TYPES[id]?.name).filter(Boolean).join(" · ");
  indicator.innerHTML = `<span class="shop-dot"></span> Abierto: ${escapeHtml(openShopNames)}`;
  indicator.onclick = () => {
    renderShopPanel();
    document.querySelector("#shop-dialog").showModal();
  };
  const panelCard = document.querySelector(".panel-card");
  if (panelCard) panelCard.insertAdjacentElement("beforebegin", indicator);
}

function renderShopPanel() {
  const el = document.querySelector("#shop-panel");
  if (!el) return;
  const openShops = shopState.openShops || [];
  if (!openShops.length) { el.innerHTML = '<p class="helper-copy">La tienda está cerrada.</p>'; return; }
  const allItems = [];
  openShops.forEach(shopId => {
    const stock = shopState.shopStock?.[shopId] || {};
    Object.entries(stock).forEach(([itemId, itemData]) => {
      if (itemData.qty > 0) {
        const dbItem = ITEM_DATABASE.find(([id]) => id === itemId);
        if (dbItem) allItems.push({ shopId, itemId, dbItem, qty: itemData.qty, price: itemData.price, coin: itemData.coin || 'po' });
      }
    });
  });
  if (!allItems.length) { el.innerHTML = '<p class="helper-copy">El mercader no tiene nada en stock.</p>'; return; }
  el.innerHTML = '<p class="eyebrow" style="margin-bottom:10px">Mercader</p><div style="display:grid;gap:8px">' +
    allItems.map(({shopId, itemId, dbItem, qty, price, coin}) => `
      <div class="shop-item-card">
        <div>
          <strong>${escapeHtml(dbItem[1])}</strong>
          <p style="color:var(--muted);font-size:.75rem">${escapeHtml(dbItem[2])} · Stock: ${qty} · ${price} ${(coin||'po').toUpperCase()}</p>
        </div>
        <div style="display:flex;align-items:center;gap:6px">
          <input type="number" min="1" max="${qty}" value="1" class="shop-qty-input" style="width:48px;text-align:center" />
          <button class="small-button gold-button" data-buy-item="${itemId}" data-buy-shop="${shopId}" data-buy-price="${price}" data-buy-coin="${coin||'po'}">Comprar</button>
        </div>
      </div>`).join("") + '</div>';
}

function renderDMShopPanel() {
  const el = document.querySelector("#dm-shop-panel");
  if (!el) return;
  const shopButtons = Object.entries(SHOP_TYPES).map(([id, shop]) => {
    const isOpen = shopState.openShops?.includes(id);
    return `<button class="small-button ${isOpen ? 'gold-button' : ''}" data-toggle-shop="${id}" style="margin:3px">${isOpen ? '🟢' : '⚪'} ${shop.name}</button>`;
  }).join("");
  const stockEditor = (shopState.openShops || []).map(shopId => {
    const shop = SHOP_TYPES[shopId];
    const stock = shopState.shopStock?.[shopId] || {};
    const items = shop.defaultItems.map(([itemId, defaultQty]) => {
      const dbItem = ITEM_DATABASE.find(([id]) => id === itemId);
      if (!dbItem) return "";
      const s = stock[itemId] || { qty: defaultQty, price: dbItem[4] || 0, coin: "po" };
      const coin = s.coin || "po";
      return `<div class="dm-stock-row">
        <span style="flex:1;font-size:.8rem;color:var(--muted)">${escapeHtml(dbItem[1])}</span>
        <input type="number" min="0" value="${s.qty}" class="dm-stock-qty" data-shop="${shopId}" data-item="${itemId}" style="width:48px;text-align:center" />
        <input type="number" min="0" value="${s.price}" class="dm-stock-price" data-shop="${shopId}" data-item="${itemId}" style="width:50px;text-align:center" />
        <select class="dm-stock-coin" data-shop="${shopId}" data-item="${itemId}" style="width:54px;font-size:.65rem;padding:2px">
          <option value="pc" ${coin==='pc'?'selected':''}>PC</option>
          <option value="pp" ${coin==='pp'?'selected':''}>PP</option>
          <option value="po" ${coin==='po'?'selected':''}>PO</option>
        </select>
      </div>`;
    }).filter(Boolean).join("");
    return `<div class="dm-trade-section" style="margin-top:10px">
      <h3 style="color:var(--gold);margin-bottom:8px">${shop.name}</h3>
      <div style="display:grid;grid-template-columns:1fr 48px 50px 54px;gap:4px;margin-bottom:4px">
        <span style="font-size:.6rem;color:var(--muted);text-transform:uppercase">Objeto</span>
        <span style="font-size:.6rem;color:var(--muted);text-align:center;text-transform:uppercase">Stock</span>
        <span style="font-size:.6rem;color:var(--muted);text-align:center;text-transform:uppercase">Precio</span>
        <span style="font-size:.6rem;color:var(--muted);text-align:center;text-transform:uppercase">Moneda</span>
      </div>${items}
      <div style="display:flex;gap:6px;margin-top:8px">
        <button class="small-button gold-button" data-save-shop="${shopId}" style="flex:1">Guardar</button>
        <button class="small-button danger-button" data-reset-shop="${shopId}" style="flex:1">Restablecer stock</button>
      </div>
    </div>`;
  }).join("");
  el.innerHTML = `<div class="dm-trade-section"><h3 style="color:var(--gold);margin-bottom:10px">Tiendas</h3><div style="display:flex;flex-wrap:wrap">${shopButtons}</div></div>${stockEditor}`;

  el.querySelectorAll("[data-toggle-shop]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const shopId = btn.dataset.toggleShop;
      const ns = { ...shopState, openShops: [...(shopState.openShops || [])], shopStock: { ...(shopState.shopStock || {}) } };
      if (ns.openShops.includes(shopId)) {
        ns.openShops = ns.openShops.filter(s => s !== shopId);
      } else {
        ns.openShops.push(shopId);
        if (!ns.shopStock[shopId]) {
          ns.shopStock[shopId] = {};
          SHOP_TYPES[shopId].defaultItems.forEach(([itemId, defaultQty]) => {
            const dbItem = ITEM_DATABASE.find(([id]) => id === itemId);
            if (dbItem) {
              const price = dbItem[4] || 0;
              ns.shopStock[shopId][itemId] = { qty: defaultQty, price, coin: defaultCoinFor(price, itemId) };
            }
          });
        }
      }
      shopState = ns;
      await saveShopState(shopState);
      renderDMShopPanel();
    });
  });
  el.querySelectorAll("[data-save-shop]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const shopId = btn.dataset.saveShop;
      const ns = { ...shopState, shopStock: { ...(shopState.shopStock || {}) } };
      ns.shopStock[shopId] = {};
      el.querySelectorAll(`.dm-stock-qty[data-shop="${shopId}"]`).forEach(qi => {
        const itemId = qi.dataset.item;
        const pi = el.querySelector(`.dm-stock-price[data-shop="${shopId}"][data-item="${itemId}"]`);
        const ci = el.querySelector(`.dm-stock-coin[data-shop="${shopId}"][data-item="${itemId}"]`);
        ns.shopStock[shopId][itemId] = { qty: parseInt(qi.value) || 0, price: parseInt(pi?.value) || 0, coin: ci?.value || "po" };
      });
      shopState = ns;
      await saveShopState(shopState);
      showToast("Stock guardado.");
    });
  });
  el.querySelectorAll("[data-reset-shop]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const shopId = btn.dataset.resetShop;
      const ns = { ...shopState, shopStock: { ...(shopState.shopStock || {}) } };
      ns.shopStock[shopId] = {};
      SHOP_TYPES[shopId].defaultItems.forEach(([itemId, defaultQty]) => {
        const dbItem = ITEM_DATABASE.find(([id]) => id === itemId);
        if (dbItem) {
          const price = dbItem[4] || 0;
          ns.shopStock[shopId][itemId] = { qty: defaultQty, price, coin: defaultCoinFor(price, itemId) };
        }
      });
      shopState = ns;
      await saveShopState(shopState);
      renderDMShopPanel();
      showToast("Stock restablecido a valores por defecto.");
    });
  });
}

function renderHome() {
  // Campaign switcher — lets you jump between the main (shared) campaign and your
  // own solo local one without reloading the page.
  const switcherEl = document.querySelector("#campaign-switcher");
  if (switcherEl) {
    // The solo campaign is only selectable from the DM/admin account — other players
    // sharing this link never see the tab at all.
    const otherCampaignBtn = window._isDM
      ? `<button class="campaign-btn${activeCampaignId === "local" ? " active" : ""}" data-campaign="local" type="button">${escapeHtml(LOCAL_CAMPAIGN_NAME)}</button>`
      : "";
    switcherEl.innerHTML = `
      <button class="campaign-btn${activeCampaignId === "main" ? " active" : ""}" data-campaign="main" type="button">La Ciudadela Sombria</button>
      ${otherCampaignBtn}
    `;
  }
  // Show DM panel button if logged in as DM — the DM role only exists in the main campaign.
  const existingDMBtn = document.querySelector("#dm-home-btn");
  if (existingDMBtn) existingDMBtn.remove();
  if (activeCampaignId === "main") {
    const dmBtn = document.createElement("button");
    dmBtn.id = "dm-home-btn";
    dmBtn.className = "small-button gold-button";
    dmBtn.style.cssText = "position:fixed;bottom:80px;right:16px;z-index:20;padding:10px 18px;font-size:.8rem";
    if (window._isDM) {
      dmBtn.textContent = "Panel DM";
      dmBtn.onclick = () => showView("dm-view");
    } else {
      dmBtn.textContent = "DM";
      dmBtn.onclick = () => {
        document.querySelector("#auth-screen").style.display = "";
      };
    }
    document.body.appendChild(dmBtn);
  }
  syncDMNav();
  document.querySelector("#character-grid").innerHTML = state.characters.map((item) => {
    const firstName = escapeHtml(item.name.split(" ")[0]);
    const weight = carriedWeight(item);
    const capacity = (item.attributes?.Fuerza || 10) * 15;
    const weightPct = capacity ? Math.min(100, (weight / capacity) * 100) : 0;
    const weightLevel = weightPct >= 90 ? "danger" : weightPct >= 75 ? "warn" : "";
    return `
    <button class="character-card" data-character="${item.id}">
      <img class="portrait" src="${escapeHtml(item.portrait)}" alt="Retrato de ${escapeHtml(item.name)}" />
      <div class="character-card-overlay">
        <h3>${firstName}</h3>
        <span class="char-identity-label">${escapeHtml(item.identity)}</span>
        <span class="char-weight-label ${weightLevel}">⚖ ${weight.toFixed(0)}/${capacity} lb</span>
      </div>
    </button>`;
  }).join("");
}

// DM mode activation - tap hero card 5 times
let _dmClicks = 0;
let _dmClickTimer = null;
document.addEventListener("click", (e) => {
  const heroCard = e.target.closest(".hero-card");
  if (!heroCard || activeCampaignId !== "main") return; // no DM role in a solo local campaign
  const isHomeView = document.querySelector("#home-view")?.classList.contains("active");
  if (!isHomeView) return;
  _dmClicks++;
  clearTimeout(_dmClickTimer);
  _dmClickTimer = setTimeout(() => { _dmClicks = 0; }, 3000);
  if (_dmClicks >= 5) {
    _dmClicks = 0;
    if (window._isDM) {
      showView("dm-view");
    } else {
      const dlg = document.querySelector("#pin-dialog");
      document.querySelector("#pin-title").textContent = "PIN del Dungeon Master";
      document.querySelector("#pin-input").value = "";
      dlg._charPw = MASTER_PASSWORD;
      dlg._isDMMode = true;
      dlg._resolve = null;
      dlg.showModal();
      setTimeout(() => document.querySelector("#pin-input").focus(), 50);
    }
  }
});

function renderDMTradePanel() {
  const el = document.querySelector("#dm-trade-panel");
  if (!el) return;
  el.innerHTML = `
    <div class="dm-trade-section">
      <h3 style="color:var(--gold);margin-bottom:10px">Vender objeto a jugador</h3>
      <div style="display:grid;gap:8px">
        <label>Objeto
          <div style="position:relative">
            <input id="dm-trade-item-name" placeholder="Busca en la base de datos..." autocomplete="off" />
            <div id="dm-trade-search-results" class="item-search-results hidden" style="position:absolute;top:100%;left:0;right:0;z-index:10;max-height:200px;overflow-y:auto"></div>
          </div>
        </label>
        <label>Precio (PO)<input id="dm-trade-price" type="number" min="0" value="0" /></label>
        <label>Destinatario
          <select id="dm-trade-target">
            ${state.characters.map(ch => '<option value="' + ch.id + '">' + escapeHtml(ch.name) + ' (' + escapeHtml(ch.player) + ')' + '</option>').join("")}
          </select>
        </label>
        <button class="small-button gold-button" id="dm-send-trade" style="width:100%;margin-top:4px">Enviar oferta</button>
      </div>
    </div>
    <div class="dm-trade-section" style="margin-top:16px">
      <h3 style="color:var(--gold);margin-bottom:10px">Transferencia directa</h3>
      <div style="display:grid;gap:8px">
        <label>De <select id="dm-from-char">${state.characters.map(ch => '<option value="' + ch.id + '">' + escapeHtml(ch.name) + '</option>').join("")}</select></label>
        <label>A <select id="dm-to-char">${state.characters.map((ch,i) => '<option value="' + ch.id + '"' + (i===1?' selected':'') + '>' + escapeHtml(ch.name) + '</option>').join("")}</select></label>
        <label>Objeto
          <div style="position:relative">
            <input id="dm-transfer-item" placeholder="Busca en el inventario..." autocomplete="off" />
            <div id="dm-transfer-search-results" class="item-search-results hidden" style="position:absolute;top:100%;left:0;right:0;z-index:10;max-height:200px;overflow-y:auto"></div>
          </div>
        </label>
        <label style="display:flex;align-items:center;gap:8px">
          <span style="white-space:nowrap;color:var(--muted);font-size:.78rem">+ PO extras</span>
          <input id="dm-transfer-po" type="number" min="0" value="0" style="width:80px" />
        </label>
        <button class="small-button gold-button" id="dm-send-transfer" style="width:100%;margin-top:4px">Transferir ahora</button>
      </div>
    </div>`;

  document.querySelector("#dm-send-trade")?.addEventListener("click", () => {
    const itemName = document.querySelector("#dm-trade-item-name").value.trim();
    const price = parseInt(document.querySelector("#dm-trade-price").value) || 0;
    const targetId = document.querySelector("#dm-trade-target").value;
    if (!itemName) { showToast("Escribe el nombre del objeto."); return; }
    const target = state.characters.find(c => c.id === targetId);
    if (!target) return;
    target.pendingTrades = target.pendingTrades || [];
    target.pendingTrades.push({ id: Date.now(), type: "purchase", itemName, price, ts: Date.now() });
    saveState(); showToast("Oferta enviada a " + target.name + ".");
    document.querySelector("#dm-trade-item-name").value = "";
  });

  document.querySelector("#dm-send-transfer")?.addEventListener("click", () => {
    const fromId = document.querySelector("#dm-from-char").value;
    const toId = document.querySelector("#dm-to-char").value;
    if (fromId === toId) { showToast("Origen y destino deben ser distintos."); return; }
    const itemInput = document.querySelector("#dm-transfer-item").value.trim();
    if (!itemInput) { showToast("Escribe que transferir."); return; }
    const from = state.characters.find(c => c.id === fromId);
    const to = state.characters.find(c => c.id === toId);
    if (!from || !to) return;
    const transferPO = parseInt(document.querySelector("#dm-transfer-po")?.value) || 0;
    if (itemInput) {
      const itemIdx = from.inventory.findIndex(i => i[1].toLowerCase().includes(itemInput.toLowerCase()));
      if (itemIdx === -1) { showToast("No encontrado en inventario de " + from.name + "."); return; }
      const item = from.inventory.splice(itemIdx, 1)[0];
      from.equipped = from.equipped.filter(id => id !== item[0]);
      to.inventory.push(item);
    }
    if (transferPO > 0) {
      if ((from.currency.po || 0) < transferPO) { showToast("No tiene suficientes PO."); return; }
      from.currency.po -= transferPO;
      to.currency.po = (to.currency.po || 0) + transferPO;
    }
    saveState(); showToast("Transferencia completada.");
    document.querySelector("#dm-transfer-item").value = "";
    document.querySelector("#dm-transfer-po").value = "0";
    document.querySelector("#dm-transfer-search-results").classList.add("hidden");
  });

  // DB search for DM trade item
  document.querySelector("#dm-trade-item-name")?.addEventListener("input", (e) => {
    const q = e.target.value.toLowerCase().trim();
    const resultsEl = document.querySelector("#dm-trade-search-results");
    if (!q || q.length < 2) { resultsEl.classList.add("hidden"); return; }
    const matches = ITEM_DATABASE.filter(([,name]) => name.toLowerCase().includes(q)).slice(0, 8);
    if (!matches.length) { resultsEl.classList.add("hidden"); return; }
    resultsEl.innerHTML = matches.map(([id, name, cat, w, val]) =>
      `<button class="search-result-btn" data-dm-sell-item="${escapeHtml(name)}" data-dm-sell-val="${val}" type="button">
        <strong>${escapeHtml(name)}</strong>
        <span>${escapeHtml(cat)} · ${val > 0 ? val + " PO" : "sin precio"}</span>
      </button>`).join("");
    resultsEl.classList.remove("hidden");
  });
  document.querySelector("#dm-trade-search-results")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-dm-sell-item]");
    if (!btn) return;
    document.querySelector("#dm-trade-item-name").value = btn.dataset.dmSellItem;
    if (!document.querySelector("#dm-trade-price").value || document.querySelector("#dm-trade-price").value === "0") {
      document.querySelector("#dm-trade-price").value = btn.dataset.dmSellVal || "0";
    }
    document.querySelector("#dm-trade-search-results").classList.add("hidden");
  });

  // Inventory search for transfer (from character)
  document.querySelector("#dm-from-char")?.addEventListener("change", () => {
    document.querySelector("#dm-transfer-item").value = "";
    document.querySelector("#dm-transfer-search-results").classList.add("hidden");
  });
  document.querySelector("#dm-transfer-item")?.addEventListener("input", (e) => {
    const q = e.target.value.toLowerCase().trim();
    const resultsEl = document.querySelector("#dm-transfer-search-results");
    if (!q || q.length < 1) { resultsEl.classList.add("hidden"); return; }
    const fromId = document.querySelector("#dm-from-char").value;
    const from = state.characters.find(c => c.id === fromId);
    if (!from) return;
    const matches = from.inventory.filter(i => i[1].toLowerCase().includes(q)).slice(0, 8);
    if (!matches.length) { resultsEl.classList.add("hidden"); return; }
    resultsEl.innerHTML = matches.map(i =>
      `<button class="search-result-btn" data-dm-transfer-item="${escapeHtml(i[1])}" type="button">
        <strong>${escapeHtml(i[1])}</strong>
        <span>${escapeHtml(i[3])} · x${i[2]}</span>
      </button>`).join("");
    resultsEl.classList.remove("hidden");
  });
  document.querySelector("#dm-transfer-search-results")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-dm-transfer-item]");
    if (!btn) return;
    document.querySelector("#dm-transfer-item").value = btn.dataset.dmTransferItem;
    document.querySelector("#dm-transfer-search-results").classList.add("hidden");
  });
}

function renderPendingTrades() {
  const item = character();
  if (!item || !item.pendingTrades?.length) return;
  document.querySelector("#trade-notification")?.remove();
  const notif = document.createElement("div");
  notif.id = "trade-notification";
  notif.className = "trade-notification";
  notif.innerHTML = "<strong class='trade-notif-title'>Oferta" + (item.pendingTrades.length > 1 ? "s" : "") + " pendiente" + (item.pendingTrades.length > 1 ? "s" : "") + " (" + item.pendingTrades.length + ")</strong>" +
    item.pendingTrades.map((t, i) => '<div class="trade-offer"><span>' +
      (t.type === "purchase"
        ? 'El DM te ofrece: "' + escapeHtml(t.itemName) + '" por ' + t.price + ' PO'
        : t.type === "exchange"
          ? escapeHtml(t.fromName) + ' te ofrece' +
            (t.offerItem ? ' "' + escapeHtml(t.offerItem) + '"' : '') +
            (t.offerPO > 0 ? ' + ' + t.offerPO + ' PO' : '') +
            (t.offerPP > 0 ? ' + ' + t.offerPP + ' PP' : '') +
            (t.offerPC > 0 ? ' + ' + t.offerPC + ' PC' : '') +
            (t.requestItem || t.requestPO || t.requestPP || t.requestPC ? ' a cambio de' : '') +
            (t.requestItem ? ' "' + escapeHtml(t.requestItem) + '"' : '') +
            (t.requestPO > 0 ? ' + ' + t.requestPO + ' PO' : '') +
            (t.requestPP > 0 ? ' + ' + t.requestPP + ' PP' : '') +
            (t.requestPC > 0 ? ' + ' + t.requestPC + ' PC' : '')
          : escapeHtml(t.itemName || "")) +
      '</span><div style="display:flex;gap:6px;margin-top:8px"><button class="small-button gold-button" data-accept-trade="' + i + '" style="flex:1">Aceptar</button><button class="small-button danger-button" data-reject-trade="' + i + '" style="flex:1">Rechazar</button></div></div>').join("");
  document.querySelector(".panel-card")?.insertAdjacentElement("afterbegin", notif);
}

function renderDMPanel() {
  const grid = document.querySelector("#dm-character-grid");
  if (!grid) return;
  renderDMShopPanel();
  grid.innerHTML = state.characters.map(ch => `
    <button class="dm-char-btn" data-dm-character="${ch.id}">
      <img src="${escapeHtml(ch.portrait)}" alt="${escapeHtml(ch.name)}" />
      <span>${escapeHtml(ch.name)}</span>
    </button>`).join("");

  // Group summary table
  const summaryEl = document.querySelector("#dm-group-summary");
  if (summaryEl) {
    summaryEl.innerHTML = state.characters.map(ch => {
      const weight = carriedWeight(ch);
      const capacity = (ch.attributes?.Fuerza || 10) * 15;
      const lastActivity = (state.activity[ch.id] || [])[0] || "Sin actividad reciente";
      const pendingCount = (ch.pendingTrades || []).length;
      return `<div class="dm-summary-row">
        <img src="${escapeHtml(ch.portrait)}" alt="" />
        <div class="dm-summary-info">
          <strong>${escapeHtml(ch.name)}</strong>
          <span class="dm-summary-meta">${ch.currency?.po || 0} PO · ${weight.toFixed(0)}/${capacity} lb${pendingCount ? ` · <span style="color:var(--gold)">${pendingCount} oferta${pendingCount>1?'s':''} pendiente${pendingCount>1?'s':''}</span>` : ''}</span>
          <span class="dm-summary-activity">${escapeHtml(lastActivity)}</span>
        </div>
      </div>`;
    }).join("");
  }
}

function renderCharacter() {
  const item = character();
  if (!item) return;
  document.querySelector("#profile-hero").innerHTML = `
    <img class="profile-portrait" src="${escapeHtml(item.portrait)}" alt="Retrato de ${escapeHtml(item.name)}" />
    <div>
      <p class="eyebrow">Personaje de ${escapeHtml(item.player)}</p>
      <h1>${escapeHtml(item.name)}</h1>
      <p>${escapeHtml(item.identity)}</p>
    </div>`;
  renderInventory();
  renderPendingTrades();
  renderShopIndicator();
  // Ficha completa: solo los personajes con datos extendidos (por ahora, LOST) muestran las pestanas extra.
  const hasFullSheet = !!item.skills;
  document.querySelector("#sheet-tabs").classList.toggle("hidden", !hasFullSheet);
  if (hasFullSheet) {
    renderTrasfondo(item);
    renderRasgos(item);
    renderHabilidades(item);
    renderClase(item);
    renderAcciones(item);
    renderFotos(item);
    renderBitacora(item);
  }
}

// ══════════════════════════════════════════════════════════════════
// Ficha completa de LOST — pestanas: Trasfondo, Rasgos, Habilidades,
// Acciones, Fotos, Bitacora. "Inventario" reutiliza el panel de siempre.
// ══════════════════════════════════════════════════════════════════
function renderTrasfondo(item) {
  const metaChips = `
    <div class="lore-meta-row">
      <span class="lore-meta-chip">Alineamiento: <strong>${escapeHtml(item.alignment || "-")}</strong></span>
      <span class="lore-meta-chip">Edad: <strong>${item.age ?? "-"}</strong></span>
      <span class="lore-meta-chip">Idiomas: <strong>${(item.languages || []).map(escapeHtml).join(", ")}</strong></span>
    </div>`;
  const longStory = (item.storyLong || []).map(block => `
    <div class="lore-block">
      <h3>${escapeHtml(block.title)}</h3>
      <p>${escapeHtml(block.text)}</p>
    </div>`).join("");
  const backgroundBlock = item.backgroundName ? `
    <div class="lore-block">
      <h3>Trasfondo: ${escapeHtml(item.backgroundName)}</h3>
      <p>${escapeHtml(item.backgroundText || "")}</p>
    </div>` : "";
  document.querySelector("#trasfondo-panel").innerHTML = `
    <div class="section-title-row"><div><p class="eyebrow">Quien es</p><h2>Trasfondo</h2></div></div>
    ${metaChips}
    <div class="lore-block">
      <h3>Apariencia</h3>
      <p>${escapeHtml(item.appearance || "")}</p>
    </div>
    ${longStory}
    ${backgroundBlock}
  `;
}

function renderRasgos(item) {
  const groups = [];
  (item.traits || []).forEach(t => { if (!groups.includes(t.group)) groups.push(t.group); });
  const groupLabel = { Humano: "Rasgos de especie: Humano", Picaro: "Rasgos de clase: Picaro", Dote: "Dotes" };
  const html = groups.map(g => `
    <p class="trait-group-title">${escapeHtml(groupLabel[g] || g)}</p>
    ${(item.traits || []).filter(t => t.group === g).map(t => `
      <div class="trait-card">
        <h4>${escapeHtml(t.name)}</h4>
        <p>${escapeHtml(t.text)}</p>
      </div>`).join("")}
  `).join("");
  document.querySelector("#rasgos-panel").innerHTML = `
    <div class="section-title-row"><div><p class="eyebrow">Como funciona</p><h2>Rasgos</h2></div></div>
    ${html || '<p class="helper-copy">Sin rasgos cargados.</p>'}
  `;
}

function renderHabilidades(item) {
  const stats = item.stats || {};
  const vitals = [
    ["Puntos de golpe", `${stats.hp ?? "-"} / ${stats.maxHp ?? "-"}`],
    ["Clase de armadura", stats.ac ?? "-"],
    ["Iniciativa", stats.initiative >= 0 ? `+${stats.initiative}` : stats.initiative ?? "-"],
    ["Velocidad", stats.speed ?? "-"],
    ["Bono de competencia", stats.proficiency >= 0 ? `+${stats.proficiency}` : stats.proficiency ?? "-"],
    ["Percepcion pasiva", stats.passivePerception ?? "-"],
  ];
  const vitalsHTML = vitals.map(([label, value]) => `
    <div class="save-chip">
      <div class="save-name">${escapeHtml(label)}</div>
      <div class="save-mod">${escapeHtml(String(value))}</div>
    </div>`).join("");
  const abilityMod = (score) => Math.floor((score - 10) / 2);
  const attrsHTML = Object.entries(item.attributes || {}).map(([name, score]) => {
    const mod = abilityMod(score);
    return `
    <div class="save-chip">
      <div class="save-name">${escapeHtml(name)}</div>
      <div class="save-mod">${score} (${mod >= 0 ? "+" : ""}${mod})</div>
    </div>`;
  }).join("");
  const saves = item.savingThrows || {};
  const saveHTML = Object.entries(saves).map(([name, mod]) => `
    <div class="save-chip">
      <div class="save-name">${escapeHtml(name)}</div>
      <div class="save-mod">${mod >= 0 ? "+" : ""}${mod}</div>
    </div>`).join("");
  const skillsHTML = (item.skills || []).map(s => `
    <div class="skill-row">
      <strong>${escapeHtml(s.name)}</strong>
      <span class="skill-stat">${escapeHtml(s.stat)}</span>
      <span class="skill-mod">${s.mod >= 0 ? "+" : ""}${s.mod}</span>
      <span class="skill-text">${escapeHtml(s.text || "")}</span>
    </div>`).join("");
  document.querySelector("#habilidades-panel").innerHTML = `
    <div class="section-title-row"><div><p class="eyebrow">Tiradas y competencias</p><h2>Habilidades</h2></div></div>
    <p class="trait-group-title">Datos vitales</p>
    <div class="save-grid">${vitalsHTML || '<p class="helper-copy">Sin datos.</p>'}</div>
    <p class="trait-group-title">Caracteristicas</p>
    <div class="save-grid">${attrsHTML || '<p class="helper-copy">Sin datos.</p>'}</div>
    <p class="trait-group-title">Tiradas de salvacion</p>
    <div class="save-grid">${saveHTML || '<p class="helper-copy">Sin datos.</p>'}</div>
    <p class="trait-group-title">Habilidades</p>
    <div class="skill-grid">${skillsHTML || '<p class="helper-copy">Sin datos.</p>'}</div>
  `;
}

function renderClase(item) {
  const currentLevel = item.stats?.level || 1;
  const subclassNote = item.subclassName
    ? `<p class="helper-copy" style="margin-bottom:14px">Subclase elegida: <strong style="color:var(--gold)">${escapeHtml(item.subclassName)}</strong> (aplica desde el nivel ${item.subclassFromLevel}). Las filas marcadas con "Asesino" son rasgos de esa subclase.</p>`
    : "";
  const rows = (item.classProgression || []).map(lvl => {
    const isCurrent = lvl.level === currentLevel;
    const featuresHTML = (lvl.features || []).map(f => `<p><strong style="color:var(--text)">${escapeHtml(f.name)}:</strong> ${escapeHtml(f.text)}</p>`).join("");
    return `
    <div class="level-row${isCurrent ? ' is-current' : ''}">
      <div class="level-badge">${lvl.level}</div>
      <div class="level-body">
        <div class="level-meta">Competencia +${lvl.prof} · Ataque furtivo ${lvl.sneak}${isCurrent ? ' · Nivel actual' : ''}</div>
        <h4>${(lvl.features || []).map(f => escapeHtml(f.name)).join(" + ")}</h4>
        ${featuresHTML}
      </div>
    </div>`;
  }).join("");
  const nextLevel = currentLevel + 1;
  const canLevelUp = (item.classProgression || []).some(l => l.level === nextLevel);
  const levelUpBtn = canLevelUp
    ? `<button class="small-button gold-button" id="level-up-btn" data-level-up="${nextLevel}" type="button">Subir a nivel ${nextLevel}</button>`
    : `<span class="helper-copy">Nivel maximo cargado (${currentLevel}).</span>`;
  document.querySelector("#clase-panel").innerHTML = `
    <div class="section-title-row">
      <div><p class="eyebrow">Picaro · progresion 1-15</p><h2>Clase</h2></div>
      ${levelUpBtn}
    </div>
    ${subclassNote}
    ${rows || '<p class="helper-copy">Sin datos de progresion.</p>'}
    <p class="helper-copy" style="margin-top:10px">La campana deberia llegar hasta nivel 15. Si sigue mas alla, avisame y agrego los niveles 16 en adelante (incluye la ultima dote de Asesino en nivel 17).</p>
  `;
}

function renderAcciones(item) {
  const html = (item.combatActions || []).map(a => `
    <div class="combat-card">
      <h4>${escapeHtml(a.title)}</h4>
      <p>${escapeHtml(a.text)}</p>
    </div>`).join("");
  document.querySelector("#acciones-panel").innerHTML = `
    <div class="section-title-row"><div><p class="eyebrow">En pleno combate</p><h2>Acciones</h2></div></div>
    ${html || '<p class="helper-copy">Sin acciones cargadas.</p>'}
  `;
}

// Esta app no tiene servidor propio (es un sitio estatico + localStorage), asi que no hay
// donde "subir" un archivo en el sentido tradicional. En vez de eso, leemos la imagen elegida
// directamente en el navegador, la reducimos de tamano con un canvas y la guardamos como
// data URL (texto) junto con el resto de la ficha. Asi funciona sin backend, con el unico
// limite de que localStorage tiene poco espacio (~5-10 MB por sitio), por eso comprimimos.
function resizeImageFile(file, maxSize = 1000, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer el archivo."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("El archivo no es una imagen valida."));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function renderFotos(item) {
  item.photos ||= [];
  const grid = item.photos.map((url, i) => `
    <div class="photo-thumb">
      <img src="${escapeHtml(url)}" alt="Foto ${i + 1}" />
      <button type="button" data-remove-photo="${i}">✕</button>
    </div>`).join("");
  document.querySelector("#fotos-panel").innerHTML = `
    <div class="section-title-row"><div><p class="eyebrow">Galeria</p><h2>Fotos</h2></div></div>
    <div class="photo-add-row">
      <label class="small-button gold-button" for="photo-file-input" style="text-align:center;cursor:pointer">
        Subir foto desde el celular/PC
        <input id="photo-file-input" type="file" accept="image/*" class="hidden" />
      </label>
    </div>
    <div class="photo-add-row">
      <input id="photo-url-input" type="url" placeholder="...o pega el link de una imagen" />
      <button class="small-button" id="photo-add-btn" type="button">+ Agregar link</button>
    </div>
    <div class="photo-grid">${grid || '<p class="helper-copy">Todavia no hay fotos.</p>'}</div>
  `;
  // saveState() is async — its synchronous body still throws QuotaExceededError
  // through the returned (rejected) promise, so this must be awaited to actually catch it.
  const addPhoto = async (url) => {
    item.photos.push(url);
    try {
      await saveState();
    } catch (e) {
      item.photos.pop();
      showToast("No hay espacio para mas fotos en este navegador. Borra alguna primero.");
      renderFotos(item);
      return;
    }
    renderFotos(item);
    showToast("Foto agregada.");
  };
  document.querySelector("#photo-add-btn")?.addEventListener("click", () => {
    const input = document.querySelector("#photo-url-input");
    const url = input.value.trim();
    if (!url) return;
    addPhoto(url);
  });
  document.querySelector("#photo-file-input")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await resizeImageFile(file);
      await addPhoto(dataUrl);
    } catch (e) {
      showToast("No se pudo cargar esa imagen.");
    }
    event.target.value = "";
  });
}

function renderBitacora(item) {
  item.sessionLog ||= [];
  const entries = item.sessionLog.map((entry, i) => `
    <div class="log-entry">
      <div class="log-entry-date">
        <span>${escapeHtml(entry.date)}</span>
        <button type="button" data-remove-log="${i}">Borrar</button>
      </div>
      <p>${escapeHtml(entry.text)}</p>
    </div>`).join("");
  document.querySelector("#bitacora-panel").innerHTML = `
    <div class="section-title-row"><div><p class="eyebrow">Que paso</p><h2>Bitacora de sesiones</h2></div></div>
    <div class="log-add-row">
      <textarea id="log-text-input" placeholder="Que paso en esta sesion..."></textarea>
      <button class="small-button gold-button" id="log-add-btn" type="button">+ Agregar entrada</button>
    </div>
    ${entries || '<p class="helper-copy">Todavia no hay entradas.</p>'}
  `;
  document.querySelector("#log-add-btn")?.addEventListener("click", () => {
    const input = document.querySelector("#log-text-input");
    const text = input.value.trim();
    if (!text) return;
    const date = new Date().toLocaleDateString("es-CL", { day: "2-digit", month: "short", year: "numeric" });
    item.sessionLog.unshift({ date, text });
    saveState();
    renderBitacora(item);
    showToast("Entrada guardada.");
  });
}
function renderItemCard(entry, equipped, showEquip) {
  const [id, name, quantity, itemCategory, description] = entry;
  const valueField = entry[7] ?? 0;
  const descConverted = piesAMetros(description);
  const isConsumable = itemCategory === "Consumible";
  const isEquip = itemCategory === "Equipo";
  const isRope = /cuerda|soga/i.test(name);
  const primaryAction = isEquip
    ? `<button class="small-button gold-button" data-equip-item="${id}">${equipped ? "Quitar" : "Equipar"}</button>`
    : isConsumable && !isRope
      ? `<div class="use-controls">
           <button class="small-button gold-button" data-use-item="${id}" ${quantity < 1 ? "disabled" : ""}>Usar</button>
           <input class="use-amount-input" type="number" min="1" max="${quantity}" value="1" data-use-amount-for="${id}" />
         </div>`
      : "";
  const weightLb = entry[6] ?? 0;
  const weightDisplay = weightLb > 0 ? `${weightLb} lb` : null;
  const metaChips = [
    weightDisplay ? `<span class="item-meta-chip">⚖ ${weightDisplay}</span>` : null,
    valueField > 0 ? `<span class="item-meta-chip item-meta-gold">◈ ${valueField} PO</span>` : null,
  ].filter(Boolean).join("");
  const dragAttrs = !equipped ? ` draggable="true" data-drag-id="${id}"` : "";
  return `
    <article class="inventory-item${equipped ? ' is-equipped' : ' is-draggable'}"${dragAttrs}>
      <div>
        <h3>${escapeHtml(name)} <span class="quantity">${isRope ? quantity + ' ft' : 'x' + quantity}</span>${equipped ? ' <span class="equipped-badge">Equipado</span>' : ""}</h3>
        <p class="item-desc">${isEquip ? `<span class="item-slot-label">${escapeHtml(SLOT_LABELS[equipmentSlot(entry)])}</span> · ` : ""}${escapeHtml(descConverted)}</p>
        ${metaChips ? `<div class="item-meta-row">${metaChips}</div>` : ""}
      </div>
      <div class="item-actions">
        ${primaryAction}
        ${isRope ? `<button class="small-button gold-button" data-rope-item="${id}">± pies</button>` : ''}
        ${!isRope && hasDMPowers() ? `<button class="small-button" data-add-one-item="${id}">+1</button>` : ''}
        ${hasDMPowers() ? `<button class="small-button" data-sell-item="${id}" data-sell-value="${valueField}" data-sell-qty="${quantity}">Vender</button>` : ''}
        ${hasDMPowers() ? `<button class="small-button" data-edit-item="${id}">✎</button>` : ''}
        <button class="small-button danger-button" data-drop-item="${id}">Tirar</button>
      </div>
    </article>`;
}

function renderTradePanel(item) {
  const others = state.characters.filter(c => c.id !== item.id);
  const othersOpts = others.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
  const invItems = item.inventory.filter(i => i[3] !== "Historia");
  const invOpts = invItems.map(i => `<option value="${i[0]}">${escapeHtml(i[1])} x${i[2]}</option>`).join("");
  // A <select> without any pre-selected option defaults to its first entry — so the
  // "A cambio de" list below must start out populated with THAT same first character's items.
  const defaultTarget = others[0];
  const requestOptsFor = (target) => {
    const items = target ? target.inventory.filter(i => i[3] !== "Historia") : [];
    return '<option value="">-- Sin objeto --</option>' + items.map(i => `<option value="${i[0]}">${escapeHtml(i[1])} x${i[2]}</option>`).join("");
  };

  return `
    <div class="trade-panel-section">
      <h3 class="trade-panel-title">Envio directo</h3>
      <p style="color:var(--muted);font-size:.75rem;margin-bottom:10px">El objeto se transfiere al instante.</p>
      <div style="display:grid;gap:8px">
        <label>Objeto a enviar
          <select id="tp-send-item">${invOpts || '<option value="">Sin objetos</option>'}</select>
        </label>
        <label style="display:flex;align-items:center;gap:8px">
          <span style="white-space:nowrap;color:var(--muted);font-size:.78rem">+ PO extras</span>
          <input id="tp-send-po" type="number" min="0" value="0" style="width:80px" />
        </label>
        <label>Enviar a
          <select id="tp-send-to">${othersOpts}</select>
        </label>
        <button class="small-button gold-button" id="tp-send-btn" style="width:100%;margin-top:4px" ${!invOpts ? 'disabled' : ''}>Enviar ahora</button>
      </div>
    </div>
    <div class="trade-panel-section" style="margin-top:14px">
      <h3 class="trade-panel-title">Proponer intercambio</h3>
      <p style="color:var(--muted);font-size:.75rem;margin-bottom:10px">El otro jugador debe aceptar.</p>
      <div style="display:grid;gap:8px">
        <label>Con quien
          <select id="tp-trade-to">${othersOpts}</select>
        </label>
        <label>Tu ofreces (objeto, opcional)
          <select id="tp-offer-item"><option value="">-- Sin objeto --</option>${invOpts}</select>
        </label>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px">
          <label style="font-size:.72rem">PO<input id="tp-offer-po" type="number" min="0" value="0" /></label>
          <label style="font-size:.72rem">PP<input id="tp-offer-pp" type="number" min="0" value="0" /></label>
          <label style="font-size:.72rem">PC<input id="tp-offer-pc" type="number" min="0" value="0" /></label>
        </div>
        <label>A cambio de (objeto, opcional)
          <select id="tp-request-item">${requestOptsFor(defaultTarget)}</select>
        </label>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px">
          <label style="font-size:.72rem">PO<input id="tp-request-po" type="number" min="0" value="0" /></label>
          <label style="font-size:.72rem">PP<input id="tp-request-pp" type="number" min="0" value="0" /></label>
          <label style="font-size:.72rem">PC<input id="tp-request-pc" type="number" min="0" value="0" /></label>
        </div>
        <button class="small-button gold-button" id="tp-trade-btn" style="width:100%;margin-top:4px">Proponer intercambio</button>
      </div>
    </div>`;
}

// Repopulates "A cambio de" with whoever is currently picked in "Con quien", so it's
// always a straight list of THAT character's items — same behavior as "Tu ofreces".
// Must be re-attached every time renderTradePanel()'s HTML is re-inserted.
function wireTradePanelEvents(item) {
  const toSelect = document.querySelector("#tp-trade-to");
  const reqSelect = document.querySelector("#tp-request-item");
  if (!toSelect || !reqSelect) return;
  toSelect.addEventListener("change", () => {
    const target = state.characters.find(c => c.id === toSelect.value);
    const items = target ? target.inventory.filter(i => i[3] !== "Historia") : [];
    reqSelect.innerHTML = '<option value="">-- Sin objeto --</option>' + items.map(i => `<option value="${i[0]}">${escapeHtml(i[1])} x${i[2]}</option>`).join("");
  });
}

function getActiveTab() {
  return document.querySelector(".inv-tab.active")?.dataset?.invTab || "equipo";
}
function setActiveTab(tabId) {
  document.querySelectorAll(".inv-tab").forEach(t => t.classList.toggle("active", t.dataset.invTab === tabId));
  document.querySelectorAll(".inv-panel").forEach(p => p.classList.toggle("active", p.id === "inv-" + tabId));
}

function renderInventory() {
  const activeTab = getActiveTab();
  const item = character();
  item.equipped ||= [];
  item.currency ||= { ...EMPTY_CURRENCY };

  // Currency
  const totalCoins = Object.values(item.currency || {}).reduce((s, v) => s + (v || 0), 0);
  const coinWeight = totalCoins / 50;
  // Order by value: copper < silver < electrum < gold < platinum
  const CURRENCY_ORDER = ["pc", "pp", "po", "ppt"];
  // Add conversion table toggle
  const coinWeightElParent = document.querySelector("#coin-weight-total")?.parentElement;
  const existingToggle = document.querySelector("#coin-conversion-table");
  if (!existingToggle && coinWeightElParent) {
    const toggleBtn = document.createElement("button");
    toggleBtn.id = "coin-conversion-btn";
    toggleBtn.className = "small-button";
    toggleBtn.style.cssText = "font-size:.65rem;padding:3px 8px;margin-top:6px";
    toggleBtn.textContent = "Tabla de conversión";
    toggleBtn.onclick = () => {
      const table = document.getElementById("coin-conversion-table");
      table.classList.toggle("hidden");
      toggleBtn.textContent = table.classList.contains("hidden") ? "Tabla de conversión" : "Ocultar tabla";
    };
    const table = document.createElement("div");
    table.id = "coin-conversion-table";
    table.className = "hidden"; table.style.cssText = "margin-top:6px";
    table.innerHTML = `
      <div class="coin-table-wrap"><table class="coin-table">
        <thead><tr><th>Moneda</th><th>PC</th><th>PP</th><th>PO</th><th>PPT</th></tr></thead>
        <tbody>
          <tr><td>1 PC</td><td>1</td><td>1/10</td><td>1/100</td><td>1/1000</td></tr>
          <tr><td>1 PP</td><td>10</td><td>1</td><td>1/10</td><td>1/100</td></tr>
          <tr><td>1 PO</td><td>100</td><td>10</td><td>1</td><td>1/10</td></tr>
          <tr><td>1 PPT</td><td>1000</td><td>100</td><td>10</td><td>1</td></tr>
        </tbody>
      </table></div>`;
    coinWeightElParent.appendChild(toggleBtn);
    coinWeightElParent.appendChild(table);
  }

  document.querySelector("#currency-grid").innerHTML = CURRENCY_ORDER.map((key) => {
    const labelParts = CURRENCY_LABELS[key].split("|");
    const abbr = labelParts[0];
    const name = labelParts[1];
    const qty = item.currency[key] || 0;
    return `
    <button class="currency-item" data-open-currency="${key}" type="button">
      <span class="coin-abbr">${abbr}</span>
      <span class="coin-name">${name}</span>
      <strong class="coin-qty">${qty}</strong>
    </button>`;
  }).join("");
  // Show total coin weight below grid
  const coinWeightEl = document.querySelector("#coin-weight-total");
  if (coinWeightEl) coinWeightEl.textContent = totalCoins > 0 ? `${totalCoins} monedas = ${coinWeight.toFixed(2)} lb` : "";

  // Carry weight
  const weight = carriedWeight(item);
  const capacity = (item.attributes.Fuerza || 0) * 15;
  const weightPercent = capacity ? Math.min(100, weight / capacity * 100) : 0;
  document.querySelector("#carry-card").innerHTML = `
    <div class="carry-heading">
      <span>Carga transportada</span>
      <strong>${weight.toFixed(1)} / ${capacity} lb</strong>
    </div>
    <div class="carry-track"><span style="width: ${weightPercent}%" class="${weightPercent >= 90 ? 'danger' : weightPercent >= 75 ? 'warn' : ''}"></span></div>
    <p>${weight > capacity ? "⚠️ Superando capacidad de carga." : `${weightPercent.toFixed(0)}% de capacidad usada`}</p>`;

  // ── Tab: En uso ── sorted by slot, equipped first ──
  const activoItems = item.inventory.filter(e => ACTIVO_CATEGORIES.includes(e[3]));
  const slotRank = (entry) => {
    const slot = equipmentSlot(entry);
    const idx = SLOT_ORDER.indexOf(slot);
    return idx === -1 ? SLOT_ORDER.length : idx;
  };
  const equippedSorted = activoItems
    .filter(e => item.equipped.includes(e[0]))
    .sort((a, b) => slotRank(a) - slotRank(b));
  const catOrder = ["Equipo", "Consumible", "Tesoro"];
  const unequippedEquipo = activoItems
    .filter(e => !item.equipped.includes(e[0]) && e[3] === "Equipo")
    .sort((a, b) => slotRank(a) - slotRank(b));
  const unequippedRest = activoItems
    .filter(e => !item.equipped.includes(e[0]) && e[3] !== "Equipo")
    .sort((a, b) => {
      const catDiff = catOrder.indexOf(a[3]) - catOrder.indexOf(b[3]);
      return catDiff !== 0 ? catDiff : slotRank(a) - slotRank(b);
    });
  const equippedSection = equippedSorted.length ? `
    <section class="inventory-section">
      <h3 class="inventory-section-title">Equipado</h3>
      ${equippedSorted.map(e => renderItemCard(e, true, true)).join("")}
    </section>` : "";
  const unequippedEquipoSection = unequippedEquipo.length ? `
    <section class="inventory-section">
      <h3 class="inventory-section-title">Sin equipar</h3>
      ${unequippedEquipo.map(e => renderItemCard(e, false, true)).join("")}
    </section>` : "";
  const unequippedRestSection = unequippedRest.length ? `
    <section class="inventory-section">
      <h3 class="inventory-section-title">Consumibles y tesoros</h3>
      ${unequippedRest.map(e => renderItemCard(e, false, true)).join("")}
    </section>` : "";
  const activoSections = equippedSection + unequippedEquipoSection + unequippedRestSection;

  // ── Tab: Mochila (Utilidad + Historia) ──
  const mochilaItems = item.inventory.filter(e => MOCHILA_CATEGORIES.includes(e[3]));
  const mochilaOrder = ["Historia", "Utilidad"];
  const mochilaSections = mochilaOrder.map((cat) => {
    const catItems = mochilaItems.filter(e => e[3] === cat);
    if (!catItems.length) return "";
    const catLabel = cat === "Historia" ? "Objetos personales" : "Utilidades";
    return `<section class="inventory-section">
      <h3 class="inventory-section-title">${catLabel}</h3>
      ${catItems.map(e => renderItemCard(e, false, false)).join("")}
    </section>`;
  }).join("");

  // ── Tab: Equipo (equipado primero, luego sin equipar por slot) ──
  const equipoItems = item.inventory.filter(e => e[3] === "Equipo");
  const equippedItems4 = equipoItems.filter(e => item.equipped.includes(e[0])).sort((a,b) => slotRank(a)-slotRank(b));
  // Sin ordenar por slot a proposito: el orden de este array (item.inventory) es el que
  // el jugador puede reacomodar arrastrando las tarjetas (los equipados no se arrastran).
  const unequippedItems4 = equipoItems.filter(e => !item.equipped.includes(e[0]));
  const equipoHTML = [
    equippedItems4.length ? `<section class="inventory-section"><h3 class="inventory-section-title">Equipado</h3>${equippedItems4.map(e=>renderItemCard(e,true,true)).join("")}</section>` : "",
    unequippedItems4.length ? `<section class="inventory-section"><h3 class="inventory-section-title">Sin equipar</h3>${unequippedItems4.map(e=>renderItemCard(e,false,true)).join("")}</section>` : "",
  ].join("") || '<p class="helper-copy">Sin equipo.</p>';

  // ── Tab: Consumibles ──
  const consumItems = item.inventory.filter(e => e[3] === "Consumible");
  const consumHTML = consumItems.length ? consumItems.map(e=>renderItemCard(e,false,false)).join("") : '<p class="helper-copy">Sin consumibles.</p>';

  // ── Tab: Tesoros ──
  const tesItems = item.inventory.filter(e => e[3] === "Tesoro");
  const tesTotalValue = tesItems.reduce((sum, e) => sum + (e[7] || 0) * e[2], 0);
  const tesHTML = tesItems.length
    ? `<div class="treasure-total">Valor total: <strong>${tesTotalValue} PO</strong></div>` + tesItems.map(e=>renderItemCard(e,false,false)).join("")
    : '<p class="helper-copy">Sin tesoros.</p>';

  // Comercio only makes sense when there is someone else in the campaign to trade with —
  // a solo local campaign has just one character, so the tab is skipped entirely.
  const hasOtherCharacters = state.characters.length > 1;
  const comercioTabBtn = hasOtherCharacters ? '<button class="inv-tab" data-inv-tab="envios">Comercio</button>' : '';
  const comercioPanel = hasOtherCharacters ? `<div class="inv-panel" id="inv-envios">${renderTradePanel(item)}</div>` : '';

  // Render tabs
  document.querySelector("#inventory-list").innerHTML = `
    <div class="inv-tabs">
      <button class="inv-tab active" data-inv-tab="equipo">Equipo</button>
      <button class="inv-tab" data-inv-tab="consumibles">Consumibles</button>
      <button class="inv-tab" data-inv-tab="tesoros">Tesoros</button>
      <button class="inv-tab" data-inv-tab="mochila">Mochila</button>
      ${comercioTabBtn}
    </div>
    <div class="inv-panel active" id="inv-equipo">${equipoHTML}</div>
    <div class="inv-panel" id="inv-consumibles">${consumHTML}</div>
    <div class="inv-panel" id="inv-tesoros">${tesHTML}</div>
    <div class="inv-panel" id="inv-mochila">${mochilaSections || '<p class="helper-copy">La mochila esta vacia.</p>'}</div>
    ${comercioPanel}
`;
  if (hasOtherCharacters) wireTradePanelEvents(item);

  // Restore active tab
  setActiveTab(activeTab);

  const activity = state.activity[item.id] || [];
  document.querySelector("#activity-list").innerHTML = activity.map((entry) => `<p class="activity-entry">${escapeHtml(entry)}</p>`).join("") || '<p class="helper-copy">Todavia no hay movimientos.</p>';
}
function addActivity(message) {
  state.activity[activeCharacterId] ||= [];
  state.activity[activeCharacterId].unshift(message);
  state.activity[activeCharacterId] = state.activity[activeCharacterId].slice(0, 8);
}
async function activateCharacter(id) {
  const ok = await checkPassword(id);
  if (!ok) return;
  activeCharacterId = id;
  document.querySelectorAll(".sheet-tab").forEach(b => b.classList.toggle("active", b.dataset.sheetTab === "inventario"));
  document.querySelectorAll(".sheet-panel").forEach(p => p.classList.toggle("active", p.id === "tab-inventario"));
  renderCharacter();
  showView("character-view");
  document.querySelector("#open-add-item").classList.toggle("hidden", !hasDMPowers());
}

// ── Arrastrar y soltar para reordenar el inventario ──
// Solo los objetos SIN equipar son arrastrables (ver renderItemCard: draggable solo si !equipped).
// Reordena directamente el array item.inventory, que es la fuente de verdad del orden mostrado
// para Equipo (sin equipar), Consumibles, Tesoros y Mochila.
let draggedItemId = null;
document.addEventListener("dragstart", (event) => {
  const card = event.target.closest(".inventory-item[draggable='true']");
  if (!card) return;
  draggedItemId = card.dataset.dragId;
  card.classList.add("dragging");
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", draggedItemId);
});
document.addEventListener("dragend", () => {
  document.querySelectorAll(".inventory-item.dragging").forEach((el) => el.classList.remove("dragging"));
  document.querySelectorAll(".inventory-item.drag-over").forEach((el) => el.classList.remove("drag-over"));
  draggedItemId = null;
});
document.addEventListener("dragover", (event) => {
  if (!draggedItemId) return;
  const card = event.target.closest(".inventory-item[draggable='true']");
  if (!card || card.dataset.dragId === draggedItemId) return;
  event.preventDefault();
  card.classList.add("drag-over");
});
document.addEventListener("dragleave", (event) => {
  const card = event.target.closest(".inventory-item[draggable='true']");
  if (card) card.classList.remove("drag-over");
});
document.addEventListener("drop", (event) => {
  const card = event.target.closest(".inventory-item[draggable='true']");
  if (!card || !draggedItemId) return;
  event.preventDefault();
  card.classList.remove("drag-over");
  const targetId = card.dataset.dragId;
  if (targetId === draggedItemId) return;
  const currentCharacter = character();
  const inv = currentCharacter.inventory;
  const fromIdx = inv.findIndex((entry) => entry[0] === draggedItemId);
  if (fromIdx === -1) return;
  const [moved] = inv.splice(fromIdx, 1);
  const toIdx = inv.findIndex((entry) => entry[0] === targetId);
  inv.splice(toIdx === -1 ? inv.length : toIdx, 0, moved);
  saveState();
  renderInventory();
});

document.addEventListener("click", (event) => {
  const characterButton = event.target.closest("[data-character]");
  if (characterButton) activateCharacter(characterButton.dataset.character);

  // DM panel - click on character
  const dmCharBtn = event.target.closest("[data-dm-character]");
  if (dmCharBtn && window._isDM) {
    activeCharacterId = dmCharBtn.dataset.dmCharacter;
    renderCharacter();
    showView("character-view");
    document.querySelector("#open-add-item").classList.remove("hidden");
  }
  const campaignBtn = event.target.closest("[data-campaign]");
  if (campaignBtn) switchCampaign(campaignBtn.dataset.campaign);
  const goButton = event.target.closest("[data-go]");
  if (goButton) showView(goButton.dataset.go);
  const tab = event.target.closest("[data-tab]");
  if (tab) {
    document.querySelectorAll(".profile-tab").forEach((button) => button.classList.toggle("active", button === tab));
    document.querySelectorAll(".tab-panel").forEach((panel) => panel.classList.toggle("active", panel.id === tab.dataset.tab));
  }
  // Inventory sub-tabs
  const invTab = event.target.closest("[data-inv-tab]");
  if (invTab) {
    document.querySelectorAll(".inv-tab").forEach(b => b.classList.toggle("active", b === invTab));
    document.querySelectorAll(".inv-panel").forEach(p => p.classList.toggle("active", p.id === `inv-${invTab.dataset.invTab}`));
  }
  // Ficha completa: pestanas de nivel superior (Inventario/Trasfondo/Rasgos/...)
  const sheetTab = event.target.closest("[data-sheet-tab]");
  if (sheetTab) {
    document.querySelectorAll(".sheet-tab").forEach(b => b.classList.toggle("active", b === sheetTab));
    document.querySelectorAll(".sheet-panel").forEach(p => p.classList.toggle("active", p.id === `tab-${sheetTab.dataset.sheetTab}`));
  }
  const removePhoto = event.target.closest("[data-remove-photo]");
  if (removePhoto) {
    const currentCharacter = character();
    currentCharacter.photos.splice(Number(removePhoto.dataset.removePhoto), 1);
    saveState(); renderFotos(currentCharacter);
  }
  const removeLog = event.target.closest("[data-remove-log]");
  if (removeLog) {
    const currentCharacter = character();
    currentCharacter.sessionLog.splice(Number(removeLog.dataset.removeLog), 1);
    saveState(); renderBitacora(currentCharacter);
  }
  const levelUpBtn = event.target.closest("[data-level-up]");
  if (levelUpBtn) {
    const currentCharacter = character();
    const newLevel = Number(levelUpBtn.dataset.levelUp);
    const lvlData = (currentCharacter.classProgression || []).find(l => l.level === newLevel);
    if (lvlData) {
      currentCharacter.stats.level = newLevel;
      currentCharacter.stats.proficiency = lvlData.prof;
      const featureNames = (lvlData.features || []).map(f => f.name).join(", ");
      addActivity(`Subio a nivel ${newLevel}: ${featureNames}.`);
      saveState();
      renderClase(currentCharacter);
      renderHabilidades(currentCharacter);
      showToast(`Nivel ${newLevel}: ${featureNames}`);
    }
  }
  const useButton = event.target.closest("[data-use-item]");
  if (useButton) {
    const itemId = useButton.dataset.useItem;
    const inv = character().inventory.find(([id]) => id === itemId);
    if (!inv || inv[2] < 1) return;
    // Check if there's an amount input
    const amountInput = document.querySelector(`[data-use-amount-for="${itemId}"]`);
    const amount = amountInput ? Math.min(parseInt(amountInput.value) || 1, inv[2]) : 1;
    inv[2] = Math.max(0, inv[2] - amount);
    addActivity(`Usaste ${inv[1]} x${amount}. Quedan ${inv[2]}.`);
    saveState(); renderInventory(); showToast(`${inv[1]} x${amount} usado.`);
  }
  const equipButton = event.target.closest("[data-equip-item]");
  if (equipButton) {
    const currentCharacter = character();
    const item = currentCharacter.inventory.find(([id]) => id === equipButton.dataset.equipItem);
    if (!item) return;
    currentCharacter.equipped ||= [];
    const equipped = currentCharacter.equipped.includes(item[0]);
    if (equipped) {
      currentCharacter.equipped = currentCharacter.equipped.filter((id) => id !== item[0]);
    } else {
      const conflicts = conflictingSlots(equipmentSlot(item));
      currentCharacter.equipped = currentCharacter.equipped.filter((id) => {
        const equippedItem = currentCharacter.inventory.find(([itemId]) => itemId === id);
        return !equippedItem || !conflicts.includes(equipmentSlot(equippedItem));
      });
      currentCharacter.equipped.push(item[0]);
    }
    addActivity(`${equipped ? "Quitaste" : "Equipaste"} ${item[1]}.`);
    saveState(); renderInventory(); showToast(`${item[1]} ${equipped ? "guardado" : "equipado"}.`);
  }
  const addOneButton = event.target.closest("[data-add-one-item]");
  if (addOneButton) {
    const item = character().inventory.find(([id]) => id === addOneButton.dataset.addOneItem);
    if (!item) return;
    item[2] += 1;
    addActivity(`Agregaste ${item[1]} x1. Ahora tienes ${item[2]}.`);
    saveState(); renderInventory(); showToast(`${item[1]} +1.`);
  }
  const currencyButton = event.target.closest("[data-currency]");
  if (currencyButton) {
    const currentCharacter = character();
    const key = currencyButton.dataset.currency;
    const delta = Number(currencyButton.dataset.currencyDelta);
    currentCharacter.currency ||= { ...EMPTY_CURRENCY };
    currentCharacter.currency[key] = Math.max(0, (currentCharacter.currency[key] || 0) + delta);
    saveState(); renderInventory();
  }
  // Open currency dialog — only for DM
  const openCurrency = event.target.closest("[data-open-currency]");
  if (openCurrency && hasDMPowers()) {
    const key = openCurrency.dataset.openCurrency;
    const labelParts = CURRENCY_LABELS[key].split("|");
    const current = character()?.currency[key] || 0;
    document.querySelector("#currency-dialog-title").textContent = `${labelParts[1]} (${labelParts[0]})`;
    document.querySelector("#currency-dialog-current").textContent = `Tienes: ${current} ${labelParts[0]}`;
    document.querySelector("#currency-dialog-amount").value = "";
    document.querySelector("#currency-dialog").dataset.currencyKey = key;
    document.querySelector("#currency-dialog").showModal();
    setTimeout(() => document.querySelector("#currency-dialog-amount").focus(), 50);
    return;
  }

  // Accept/reject trades
  const acceptTrade = event.target.closest("[data-accept-trade]");
  if (acceptTrade) {
    const item = character();
    if (!item) return;
    const idx = parseInt(acceptTrade.dataset.acceptTrade);
    const trade = item.pendingTrades[idx];
    if (!trade) return;
    if (trade.type === "purchase") {
      const po = item.currency.po || 0;
      if (po < trade.price) { showToast("No tienes suficientes PO. Necesitas " + trade.price + " PO."); return; }
      item.currency.po -= trade.price;
      const dbItem = ITEM_DATABASE.find(([,n]) => n.toLowerCase() === trade.itemName.toLowerCase())
        || ITEM_DATABASE.find(([,n]) => n.toLowerCase().includes(trade.itemName.toLowerCase()));
      if (dbItem) {
        item.inventory.push([dbItem[0], dbItem[1], 1, dbItem[2], dbItem[5] || "", SLOT_BY_ITEM[dbItem[0]] || "other", dbItem[3] || 0, dbItem[4] || 0]);
      } else {
        item.inventory.push(["custom-" + Date.now(), trade.itemName, 1, "Equipo", "Comprado.", "other", 0, trade.price]);
      }
      addActivity("Compraste " + trade.itemName + " por " + trade.price + " PO.");
    } else if (trade.type === "exchange") {
      const sender = state.characters.find(c => c.id === trade.fromId);
      if (sender) {
        sender.currency ||= { ...EMPTY_CURRENCY };
        item.currency ||= { ...EMPTY_CURRENCY };
        // Make sure both sides can still actually afford what they promised before moving
        // anything — otherwise coins get created out of thin air if a balance changed meanwhile.
        const shortOn = ["po", "pp", "pc"].find((coin) => {
          const offerKey = coin === "po" ? "offerPO" : coin === "pp" ? "offerPP" : "offerPC";
          const requestKey = coin === "po" ? "requestPO" : coin === "pp" ? "requestPP" : "requestPC";
          return (trade[offerKey] || 0) > (sender.currency[coin] || 0) || (trade[requestKey] || 0) > (item.currency[coin] || 0);
        });
        if (shortOn) {
          showToast(`Ya no hay suficiente ${shortOn.toUpperCase()} para completar este intercambio.`);
          return;
        }
        // Transfer offered item (sender -> receiver)
        const sIdx = sender.inventory.findIndex(i => i[0] === trade.offeredItemId);
        if (sIdx !== -1) {
          const sent = sender.inventory.splice(sIdx, 1)[0];
          sender.equipped = sender.equipped.filter(id => id !== sent[0]);
          item.inventory.push(sent);
        }
        // Transfer requested item (receiver -> sender) — this was previously never applied.
        if (trade.requestItemId || trade.requestItem) {
          let rIdx = trade.requestItemId ? item.inventory.findIndex(i => i[0] === trade.requestItemId) : -1;
          if (rIdx === -1 && trade.requestItem) {
            rIdx = item.inventory.findIndex(i => i[1].toLowerCase() === trade.requestItem.toLowerCase());
          }
          if (rIdx !== -1) {
            const requested = item.inventory.splice(rIdx, 1)[0];
            item.equipped = item.equipped.filter(id => id !== requested[0]);
            sender.inventory.push(requested);
          } else {
            showToast(`Ya no tenias "${trade.requestItem}" - se completo el resto del intercambio.`);
          }
        }
        // Coins: the offer moves sender -> receiver, the request moves receiver -> sender.
        // (Previously only PO moved either direction; PP and PC were silently ignored.)
        ["po", "pp", "pc"].forEach((coin) => {
          const offerKey = coin === "po" ? "offerPO" : coin === "pp" ? "offerPP" : "offerPC";
          const requestKey = coin === "po" ? "requestPO" : coin === "pp" ? "requestPP" : "requestPC";
          const offerAmt = trade[offerKey] || 0;
          const requestAmt = trade[requestKey] || 0;
          if (offerAmt > 0) {
            sender.currency[coin] -= offerAmt;
            item.currency[coin] = (item.currency[coin] || 0) + offerAmt;
          }
          if (requestAmt > 0) {
            item.currency[coin] -= requestAmt;
            sender.currency[coin] = (sender.currency[coin] || 0) + requestAmt;
          }
        });
        addActivity("Intercambio aceptado con " + trade.fromName + ".");
      }
    }
    item.pendingTrades.splice(idx, 1);
    document.querySelector("#trade-notification")?.remove();
    saveState(); renderCharacter(); showToast("Trato aceptado.");
  }
  const rejectTrade = event.target.closest("[data-reject-trade]");
  if (rejectTrade) {
    const item = character();
    if (!item) return;
    const idx = parseInt(rejectTrade.dataset.rejectTrade);
    const trade = item.pendingTrades[idx];
    if (!trade) return;
    // Add to rejected list to prevent re-appearing on reload
    item.rejectedTradeIds = item.rejectedTradeIds || [];
    item.rejectedTradeIds.push(trade.id);
    // Keep only last 20 rejected IDs
    if (item.rejectedTradeIds.length > 20) item.rejectedTradeIds = item.rejectedTradeIds.slice(-20);
    item.pendingTrades.splice(idx, 1);
    document.querySelector("#trade-notification")?.remove();
    saveState(); renderCharacter(); showToast("Oferta rechazada.");
  }

  // DM sell button
  const sellBtn = event.target.closest("[data-sell-item]");
  if (sellBtn && hasDMPowers()) {
    const itemId = sellBtn.dataset.sellItem;
    const itemValue = parseFloat(sellBtn.dataset.sellValue) || 0;
    const suggested = Math.floor(itemValue / 2);
    const item = character();
    if (!item) return;
    const inv = item.inventory.find(i => i[0] === itemId);
    if (!inv) return;
    const maxQty = parseInt(sellBtn.dataset.sellQty) || 1;
    document.querySelector("#sell-dialog-title").textContent = 'Vender: ' + inv[1];
    const input = document.querySelector("#sell-price-input");
    input.placeholder = suggested + " PO (valor aprox.)";
    input.value = "";
    input.dataset.itemId = itemId;
    input.dataset.suggested = suggested;
    // Show quantity selector
    const qtyWrap = document.querySelector("#sell-qty-wrap");
    const qtyInput = document.querySelector("#sell-qty-input");
    if (maxQty > 1) {
      qtyWrap.style.display = "block";
      qtyInput.max = maxQty;
      qtyInput.value = 1;
    } else {
      qtyWrap.style.display = "none";
      qtyInput.value = 1;
    }
    document.querySelector("#sell-dialog").showModal();
    input.focus();
    return;
  }

  // Buy from shop
  const buyBtn = event.target.closest("[data-buy-item]");
  if (buyBtn) {
    const item = character();
    if (!item) return;
    const itemId = buyBtn.dataset.buyItem;
    const shopId = buyBtn.dataset.buyShop;
    const priceEach = parseFloat(buyBtn.dataset.buyPrice) || 0;
    const coin = buyBtn.dataset.buyCoin || "po";
    const qtyInput = buyBtn.closest(".shop-item-card")?.querySelector(".shop-qty-input");
    const qty = parseInt(qtyInput?.value) || 1;
    const total = priceEach * qty;
    const newCurrency = attemptSmartPayment(item.currency, total, coin);
    if (!newCurrency) { showToast("No tienes suficiente dinero para esta compra."); return; }
    item.currency = newCurrency;
    // Add item to inventory
    const dbItem = ITEM_DATABASE.find(([id]) => id === itemId);
    if (dbItem) {
      const existing = item.inventory.find(i => i[0] === itemId);
      if (existing) { existing[2] += qty; }
      else { item.inventory.push([dbItem[0], dbItem[1], qty, dbItem[2], dbItem[5] || "", SLOT_BY_ITEM[dbItem[0]] || "other", dbItem[3] || 0, dbItem[4] || 0]); }
    }
    // Reduce stock
    const ns = { ...shopState, shopStock: { ...(shopState.shopStock || {}) } };
    if (ns.shopStock[shopId]?.[itemId]) {
      ns.shopStock[shopId][itemId] = { ...ns.shopStock[shopId][itemId], qty: Math.max(0, ns.shopStock[shopId][itemId].qty - qty) };
    }
    shopState = ns;
    addActivity("Compraste " + qty + "x " + (dbItem?.[1] || itemId) + " por " + total + " " + coin.toUpperCase() + ".");
    saveState();
    saveShopState(shopState);
    renderInventory();
    renderShopPanel();
    showToast("Comprado: " + qty + "x " + (dbItem?.[1] || itemId) + " por " + total + " PO.");
    return;
  }

  // Trade panel - send direct
  const sendBtn = event.target.closest("#tp-send-btn");
  if (sendBtn) {
    const item = character();
    if (!item) return;
    const itemId = document.querySelector("#tp-send-item")?.value;
    const sendPO = parseInt(document.querySelector("#tp-send-po")?.value) || 0;
    const toId = document.querySelector("#tp-send-to")?.value;
    if (!itemId || !toId) return;
    const idx = item.inventory.findIndex(i => i[0] === itemId);
    if (idx === -1) return;
    const sent = item.inventory.splice(idx, 1)[0];
    item.equipped = item.equipped.filter(id => id !== sent[0]);
    const target = state.characters.find(c => c.id === toId);
    if (!target) return;
    target.inventory.push(sent);
    if (sendPO > 0) {
      item.currency.po = Math.max(0, (item.currency.po || 0) - sendPO);
      target.currency.po = (target.currency.po || 0) + sendPO;
    }
    addActivity("Enviaste " + sent[1] + (sendPO > 0 ? " + " + sendPO + " PO" : "") + " a " + target.name + ".");
    saveState(); renderCharacter(); showToast(sent[1] + " enviado a " + target.name + ".");
    return;
  }

  // Trade panel - propose exchange
  const tradeBtn = event.target.closest("#tp-trade-btn");
  if (tradeBtn) {
    const item = character();
    if (!item) return;
    const itemId = document.querySelector("#tp-offer-item")?.value;
    const requestItemId = document.querySelector("#tp-request-item")?.value || "";
    const toId = document.querySelector("#tp-trade-to")?.value;
    if (!toId) return;
    // Both the offer and the request item are optional — a player can propose a trade
    // using only coins on either side.
    const offeredItem = itemId ? item.inventory.find(i => i[0] === itemId) : null;
    if (itemId && !offeredItem) return;
    const target = state.characters.find(c => c.id === toId);
    if (!target) return;
    const requestedItem = requestItemId ? target.inventory.find(i => i[0] === requestItemId) : null;
    if (requestItemId && !requestedItem) return;
    target.pendingTrades = target.pendingTrades || [];
    const offerPO = parseInt(document.querySelector("#tp-offer-po")?.value) || 0;
    const offerPP = parseInt(document.querySelector("#tp-offer-pp")?.value) || 0;
    const offerPC = parseInt(document.querySelector("#tp-offer-pc")?.value) || 0;
    const requestPO = parseInt(document.querySelector("#tp-request-po")?.value) || 0;
    const requestPP = parseInt(document.querySelector("#tp-request-pp")?.value) || 0;
    const requestPC = parseInt(document.querySelector("#tp-request-pc")?.value) || 0;
    if (!offeredItem && !offerPO && !offerPP && !offerPC) { showToast("Agrega algo para ofrecer."); return; }
    target.pendingTrades.push({
      id: Date.now(), type: "exchange",
      offerItem: offeredItem ? offeredItem[1] : "", requestItem: requestedItem ? requestedItem[1] : "",
      offerPO, offerPP, offerPC, requestPO, requestPP, requestPC,
      fromId: item.id, fromName: item.name,
      offeredItemId: offeredItem ? itemId : null,
      requestItemId: requestedItem ? requestItemId : null, ts: Date.now()
    });
    saveState(); showToast(`Intercambio propuesto a ${target.name}.`);
    return;
  }

  const dropButton = event.target.closest("[data-drop-item]");
  if (dropButton) {
    const inv = character().inventory.find(([id]) => id === dropButton.dataset.dropItem);
    if (!inv) return;
    const dlg = document.querySelector("#drop-dialog");
    dlg._dropId = dropButton.dataset.dropItem;
    document.querySelector("#drop-dialog-title").textContent = `Tirar: ${inv[1]}`;
    document.querySelector("#drop-current-qty").textContent = `Cantidad actual: ${inv[2]}`;
    document.querySelector("#drop-amount").value = inv[2];
    document.querySelector("#drop-amount").max = inv[2];
    dlg.showModal();
  }
  const editButton = event.target.closest("[data-edit-item]");
  if (editButton) openItemDialog(editButton.dataset.editItem);

  const ropeButton = event.target.closest("[data-rope-item]");
  if (ropeButton) {
    const inv = character().inventory.find(([id]) => id === ropeButton.dataset.ropeItem);
    if (!inv) return;
    const dlg = document.querySelector("#rope-dialog");
    document.querySelector("#rope-dialog-title").textContent = inv[1];
    document.querySelector("#rope-current-label").textContent = `Cantidad actual: ${inv[2]} pies`;
    dlg._ropeId = ropeButton.dataset.ropeItem;
    dlg.showModal();
  }
});
document.querySelector("#back-button").addEventListener("click", () => showView("home-view"));
function openItemDialog(editId = null) {
  const dlg = document.querySelector("#item-dialog");
  const title = document.querySelector("#item-dialog-title");
  const submitBtn = document.querySelector("#item-submit-btn");
  document.querySelector("#item-edit-id").value = editId || "";
  document.querySelector("#item-search-wrap").classList.toggle("hidden", !!editId);
  if (editId) {
    const inv = character().inventory.find(([id]) => id === editId);
    if (!inv) return;
    title.textContent = "Editar objeto";
    submitBtn.textContent = "Guardar cambios";
    document.querySelector("#item-name").value = inv[1];
    document.querySelector("#item-quantity").value = inv[2];
    document.querySelector("#item-category").value = inv[3];
    document.querySelector("#item-description").value = inv[4] || "";
    document.querySelector("#item-weight").value = inv[6] ?? 0;
    document.querySelector("#item-value").value = inv[7] ?? 0;
    document.querySelector("#item-slot").value = inv[5] || "other";
    document.querySelector("#item-slot-field").classList.add("hidden");
  } else {
    title.textContent = "Agregar objeto";
    submitBtn.textContent = "Agregar";
    document.querySelector("#item-form").reset();
    document.querySelector("#item-slot-field").classList.add("hidden");
    document.querySelector("#item-search-results").classList.add("hidden");
    document.querySelector("#item-search-results").innerHTML = "";
    document.querySelector("#item-search").value = "";
  }
  dlg.showModal();
}

document.querySelector("#open-add-item").addEventListener("click", () => openItemDialog());
document.querySelector("#cancel-item").addEventListener("click", () => document.querySelector("#item-dialog").close());
document.querySelector("#item-category").addEventListener("change", (event) => {
  // slot always auto-assigned
});

document.querySelector("#item-search").addEventListener("input", (event) => {
  const q = event.target.value.trim().toLowerCase();
  const results = document.querySelector("#item-search-results");
  if (q.length < 2) { results.classList.add("hidden"); results.innerHTML = ""; return; }
  const matches = ITEM_DATABASE.filter(([id, name, cat, w, v, desc, src]) =>
    name.toLowerCase().includes(q) || desc.toLowerCase().includes(q)
  ).slice(0, 8);
  if (!matches.length) { results.classList.add("hidden"); return; }
  results.classList.remove("hidden");
  results.innerHTML = matches.map(([id, name, cat, weight, value, desc, src]) => `
    <button type="button" class="search-result-item" data-db-id="${escapeHtml(id)}">
      <span class="search-result-name">${escapeHtml(name)}</span>
      <span class="search-result-meta">${escapeHtml(cat)} · ${weight} lb${value ? ` · ${value} PO` : ""} <em>${escapeHtml(src)}</em></span>
      <span class="search-result-desc">${escapeHtml(desc)}</span>
    </button>`).join("");
});

document.querySelector("#item-search-results").addEventListener("click", (event) => {
  const btn = event.target.closest("[data-db-id]");
  if (!btn) return;
  const found = ITEM_DATABASE.find(([i]) => i === btn.dataset.dbId);
  if (!found) return;
  const [id, name, cat, weight, value, desc] = found;
  document.querySelector("#item-name").value = name;
  document.querySelector("#item-category").value = cat;
  document.querySelector("#item-weight").value = weight;
  document.querySelector("#item-value").value = value;
  document.querySelector("#item-description").value = desc;
  document.querySelector("#item-slot-field").classList.add("hidden");
  document.querySelector("#item-search-results").classList.add("hidden");
  document.querySelector("#item-search").value = "";
});

document.querySelector("#item-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = document.querySelector("#item-name").value.trim();
  if (!name) return;
  const quantity = Number(document.querySelector("#item-quantity").value);
  const category = document.querySelector("#item-category").value;
  // Auto-assign slot from SLOT_BY_ITEM, never from the hidden selector
  const itemIdForSlot = document.querySelector("#item-edit-id").value ||
    (ITEM_DATABASE.find(([,n]) => n === name)?.[0] || "");
  const slot = category === "Equipo" ? (SLOT_BY_ITEM[itemIdForSlot] || "other") : "";
  const weight = Number(document.querySelector("#item-weight").value) || 0;
  const value = Number(document.querySelector("#item-value").value) || 0;
  const description = document.querySelector("#item-description").value.trim() || "Sin descripcion.";
  const editId = document.querySelector("#item-edit-id").value;
  if (editId) {
    const inv = character().inventory.find(([id]) => id === editId);
    if (inv) {
      inv[1] = name; inv[2] = quantity; inv[3] = category;
      inv[4] = description; inv[5] = slot; inv[6] = weight; inv[7] = value;
      addActivity(`Editaste ${name}.`);
      saveState(); renderInventory(); showToast(`${name} actualizado.`);
    }
  } else {
    const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now()}`;
    character().inventory.push([id, name, quantity, category, description, slot, weight, value]);
    addActivity(`Agregaste ${name} x${quantity}.`);
    saveState(); renderInventory(); showToast(`${name} agregado.`);
  }
  document.querySelector("#item-slot-field").classList.add("hidden");
  document.querySelector("#item-dialog").close();
});

// Rope dialog handlers
document.querySelector("#rope-cancel").addEventListener("click", () => document.querySelector("#rope-dialog").close());

// PIN dialog handlers
document.querySelector("#pin-confirm").addEventListener("click", () => {
  const dlg = document.querySelector("#pin-dialog");
  const input = document.querySelector("#pin-input").value.trim();
  const pw = dlg._charPw;
  const ok = input === MASTER_PASSWORD || input === pw;
  if (!ok) {
    document.querySelector("#pin-error").textContent = "PIN incorrecto.";
    document.querySelector("#pin-input").value = "";
    document.querySelector("#pin-input").focus();
    return;
  }
  document.querySelector("#pin-error").textContent = "";
  dlg.close();
  if (dlg._isDMMode) {
    dlg._isDMMode = false;
    window._isDM = true;
    showView("dm-view");
  } else if (dlg._resolve) {
    dlg._resolve(true);
    dlg._resolve = null;
  }
});
document.querySelector("#pin-cancel").addEventListener("click", () => {
  const dlg = document.querySelector("#pin-dialog");
  dlg.close();
  if (dlg._resolve) { dlg._resolve(false); dlg._resolve = null; }
  dlg._isDMMode = false;
});
document.querySelector("#pin-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") document.querySelector("#pin-confirm").click();
});

// Currency dialog handlers
document.querySelector("#currency-add").addEventListener("click", () => {
  const dlg = document.querySelector("#currency-dialog");
  const key = dlg.dataset.currencyKey;
  const amount = parseInt(document.querySelector("#currency-dialog-amount").value) || 0;
  if (amount === 0) { dlg.close(); return; }
  const item = character();
  if (!item) return;
  item.currency[key] = Math.max(0, (item.currency[key] || 0) + amount);
  const labelParts = CURRENCY_LABELS[key].split("|");
  addActivity(`+${amount} ${labelParts[0]}.`);
  saveState(); renderInventory(); dlg.close();
});
document.querySelector("#currency-subtract").addEventListener("click", () => {
  const dlg = document.querySelector("#currency-dialog");
  const key = dlg.dataset.currencyKey;
  const amount = parseInt(document.querySelector("#currency-dialog-amount").value) || 0;
  if (amount === 0) { dlg.close(); return; }
  const item = character();
  if (!item) return;
  item.currency[key] = Math.max(0, (item.currency[key] || 0) - amount);
  const labelParts = CURRENCY_LABELS[key].split("|");
  addActivity(`-${amount} ${labelParts[0]}.`);
  saveState(); renderInventory(); dlg.close();
});
document.querySelector("#currency-set").addEventListener("click", () => {
  const dlg = document.querySelector("#currency-dialog");
  const key = dlg.dataset.currencyKey;
  const amount = parseInt(document.querySelector("#currency-dialog-amount").value);
  if (isNaN(amount)) { dlg.close(); return; }
  const item = character();
  if (!item) return;
  item.currency[key] = Math.max(0, amount);
  const labelParts = CURRENCY_LABELS[key].split("|");
  addActivity(`${labelParts[0]} → ${amount}.`);
  saveState(); renderInventory(); dlg.close();
});
document.querySelector("#currency-cancel").addEventListener("click", () => {
  document.querySelector("#currency-dialog").close();
});

// Sell dialog
document.querySelector("#sell-confirm").addEventListener("click", () => {
  const input = document.querySelector("#sell-price-input");
  const itemId = input.dataset.itemId;
  const price = parseInt(input.value) || parseInt(input.dataset.suggested) || 0;
  const item = character();
  if (!item) return;
  const idx = item.inventory.findIndex(i => i[0] === itemId);
  if (idx === -1) return;
  const qty = parseInt(document.querySelector("#sell-qty-input").value) || 1;
  const inv2 = item.inventory[idx];
  if (inv2[2] <= qty) {
    item.inventory.splice(idx, 1);
    item.equipped = item.equipped.filter(id => id !== inv2[0]);
  } else {
    inv2[2] -= qty;
  }
  const totalPrice = price * qty;
  item.currency.po = (item.currency.po || 0) + totalPrice;
  // If item is from initial inventory, add to retired list so it doesn't come back
  if (!inv2[0].startsWith("custom-")) {
    retiredItems[activeCharacterId] = retiredItems[activeCharacterId] || [];
    if (!retiredItems[activeCharacterId].includes(inv2[0])) {
      retiredItems[activeCharacterId].push(inv2[0]);
    }
  }
  addActivity("Vendiste " + qty + "x " + inv2[1] + " por " + totalPrice + " PO.");
  saveState(); renderCharacter();
  document.querySelector("#sell-dialog").close();
  showToast(qty + "x " + inv2[1] + " vendido por " + totalPrice + " PO.");
});
document.querySelector("#sell-cancel").addEventListener("click", () => {
  document.querySelector("#sell-dialog").close();
});
document.querySelector("#shop-dialog-close").addEventListener("click", () => {
  document.querySelector("#shop-dialog").close();
});



// Drop dialog handlers
document.querySelector("#drop-cancel").addEventListener("click", () => document.querySelector("#drop-dialog").close());
document.querySelector("#drop-confirm").addEventListener("click", () => {
  const dlg = document.querySelector("#drop-dialog");
  const dropAll = document.querySelector("#drop-all-check").checked;
  const amount = dropAll ? null : (parseInt(document.querySelector("#drop-amount").value) || 1);
  const inv = character().inventory.find(([id]) => id === dlg._dropId);
  if (!inv) { dlg.close(); return; }
  if (dropAll || amount >= inv[2]) {
    character().inventory = character().inventory.filter(([id]) => id !== dlg._dropId);
    character().equipped = (character().equipped || []).filter((id) => id !== dlg._dropId);
    addActivity(`Tiraste ${inv[1]} (todo).`);
    saveState(); renderInventory(); showToast(`${inv[1]} eliminado.`);
  } else {
    inv[2] = Math.max(0, inv[2] - amount);
    addActivity(`Tiraste ${inv[1]} x${amount}. Quedan ${inv[2]}.`);
    saveState(); renderInventory(); showToast(`${inv[1]} x${amount} tirado.`);
  }
  dlg.close();
});
document.querySelector("#drop-all-check").addEventListener("change", (e) => {
  document.querySelector("#drop-amount").disabled = e.target.checked;
});
document.querySelector("#rope-minus").addEventListener("click", () => {
  const dlg = document.querySelector("#rope-dialog");
  const inv = character().inventory.find(([id]) => id === dlg._ropeId);
  if (!inv) return;
  const amount = Number(document.querySelector("#rope-amount").value) || 1;
  inv[2] = Math.max(0, inv[2] - amount);
  document.querySelector("#rope-current-label").textContent = `Cantidad actual: ${inv[2]} pies`;
  addActivity(`Usaste ${amount} m de ${inv[1]}. Quedan ${inv[2]} m.`);
  saveState(); renderInventory(); showToast(`${amount} m usados.`);
});
document.querySelector("#rope-plus").addEventListener("click", () => {
  const dlg = document.querySelector("#rope-dialog");
  const inv = character().inventory.find(([id]) => id === dlg._ropeId);
  if (!inv) return;
  const amount = Number(document.querySelector("#rope-amount").value) || 1;
  inv[2] += amount;
  document.querySelector("#rope-current-label").textContent = `Cantidad actual: ${inv[2]} pies`;
  addActivity(`Agregaste ${amount} pies a ${inv[1]}. Total: ${inv[2]} pies.`);
  saveState(); renderInventory(); showToast(`+${amount} pies.`);
});

// ── Auth gating ───────────────────────────────────────────────────
// Show login screen until user is authenticated
document.querySelector("#auth-screen").style.display = "";
document.querySelector("#app-screen").style.display = "none";

onAuthStateChanged(auth, (user) => {
  // If DM account, set DM mode
  if (user && user.email === DM_EMAIL) window._isDM = true;
  // Always hide auth screen and show app
  const authEl = document.querySelector("#auth-screen");
  const appEl = document.querySelector("#app-screen");
  if (authEl) authEl.style.display = "none";
  if (appEl) appEl.style.display = "";
  // The local solo campaign never touches Firestore — just render what's already saved locally.
  // Re-render every time (not just once) so the campaign tab appears as soon as the DM login resolves.
  if (activeCampaignId !== "main") {
    // Safety net: if this browser remembers being on the solo campaign but this session
    // is not (or no longer) the DM account, bounce back to the shared main campaign.
    if (!window._isDM) { switchCampaign("main"); return; }
    renderHome();
    return;
  }
  if (!window._firestoreLoaded) {
    window._firestoreLoaded = false;
    renderHome();
    initFirestoreSync();
  }
});

// Switches between the shared main campaign (Firestore) and a solo local campaign
// (this browser's localStorage only). Safe to call mid-session.
function switchCampaign(campaignId) {
  if (campaignId === activeCampaignId) return;
  if (campaignId !== "main" && !window._isDM) return; // only the DM/admin account can enter the solo campaign
  if (activeCampaignId === "main") {
    pauseSync();
    clearTimeout(saveTimeout); // cancel any pending Firestore write from the campaign we're leaving
  }
  activeCampaignId = campaignId;
  localStorage.setItem(ACTIVE_CAMPAIGN_KEY, campaignId);
  ITEM_DATABASE = campaignId === "main" ? ITEM_DATABASE_2014 : ITEM_DATABASE_2024;
  activeCharacterId = null;
  document.querySelector("#trade-notification")?.remove();
  if (campaignId === "main") {
    state = loadStateSync();
    if (!window._firestoreLoaded) {
      initFirestoreSync();
    } else {
      resumeSync();
    }
  } else {
    state = loadLocalCampaignState();
  }
  showView("home-view");
  renderHome();
}

// Show app immediately for all users, login only optional for DM
const authEl = document.querySelector("#auth-screen");
const appEl = document.querySelector("#app-screen");
if (authEl) authEl.style.display = "none";
if (appEl) appEl.style.display = "";

async function initFirestoreSync(retries = 3) {
  const snap = await (async () => {
    try {
      const s = await getDoc(STATE_DOC);
      return s.exists() ? s : null;
    } catch (e) {
      console.warn("Firestore initial load failed:", e);
      return null;
    }
  })();

  if (snap) {
    const data = snap.data();
    state = mergeRemoteState(JSON.parse(data.data));
    window._lastAppliedTs = data.updatedAt || Date.now();
    window._firestoreLoaded = true;
    renderHome();
    if (activeCharacterId) renderCharacter();
  } else if (retries > 0) {
    // Retry shortly in case of transient network issue — never fall back silently to stale localStorage
    setTimeout(() => initFirestoreSync(retries - 1), 1500);
    return;
  } else {
    // Could not reach Firestore after retries — proceed with localStorage but warn
    console.warn("Could not load Firestore after retries, using local data only.");
    window._firestoreLoaded = true;
  }
  firestoreReady = true;
  subscribeToChanges();
  // Load shop state
  loadShopState().then(s => { shopState = s; subscribeToShopChanges(); });
}


// ── Auth handlers (event delegation to avoid null issues) ─────────
document.addEventListener("click", async (e) => {
  if (e.target.id === "auth-login-btn" || e.target.closest("#auth-login-btn")) {
    const email = document.querySelector("#auth-email").value.trim();
    const password = document.querySelector("#auth-password").value;
    const err = document.querySelector("#auth-error");
    if (!email || !password) { err.textContent = "Completa todos los campos."; return; }
    try {
      await signInWithEmailAndPassword(auth, email, password);
      err.textContent = "";
    } catch(e2) {
      err.textContent = e2.code === "auth/invalid-credential" ? "Email o contraseña incorrectos." : "Error: " + e2.message;
    }
  }
  if (e.target.id === "auth-register-btn" || e.target.closest("#auth-register-btn")) {
    const email = document.querySelector("#auth-email").value.trim();
    const password = document.querySelector("#auth-password").value;
    const err = document.querySelector("#auth-error");
    if (!email || !password) { err.textContent = "Completa todos los campos."; return; }
    if (password.length < 6) { err.textContent = "La contraseña debe tener al menos 6 caracteres."; return; }
    try {
      await createUserWithEmailAndPassword(auth, email, password);
      err.textContent = "";
    } catch(e2) {
      err.textContent = e2.code === "auth/email-already-in-use" ? "Ese email ya tiene una cuenta." : "Error: " + e2.message;
    }
  }
  if (e.target.id === "auth-logout-btn") signOut(auth);
  if (e.target.id === "auth-close-btn") document.querySelector("#auth-screen").style.display = "none";
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("./service-worker.js");
