const STORAGE_KEY = "ciudadela-sombria-2024-v1";
// Grupo 2024 (Kelsier, Kolin, Rokudan, Gromar). La clave anterior
// ("ciudadela-sombria-jugadores-v2") era del grupo antiguo y queda intacta en cada navegador.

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

// Pruebas locales: en localhost la app lee Firebase pero NUNCA escribe en el.
const LOCAL_TEST = ["localhost", "127.0.0.1"].includes(location.hostname);
async function cloudWrite(ref, data) {
  if (LOCAL_TEST) { console.info("[prueba local] escritura a Firebase omitida:", ref.path); return; }
  return setDoc(ref, data);
}

const firebaseApp = initializeApp(firebaseConfig);
const db = getFirestore(firebaseApp);
const auth = getAuth(firebaseApp);
const DM_EMAIL = "matias.patapia@hotmail.com";
// Grupo 2024 en documentos propios: "campana/estado" y "campana/tienda" son del grupo
// antiguo y no se tocan.
const STATE_DOC = doc(db, "campana", "estado-2024");
// ── Tiendas ────────────────────────────────────────────────────────
// Moneda preferida para algun objeto concreto (si no, se elige la que da un precio entero).
const ITEM_COIN_OVERRIDE = {};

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

// Los precios de ITEM_DATABASE estan en PO. Las tiendas guardan { price, coin } con precio entero
// en esa moneda: 0,04 PO -> 4 PC; 0,5 PO -> 5 PP; 25 PO -> 25 PO.
function defaultShopPrice(valuePO, itemId) {
  const pc = Math.round((valuePO || 0) * 100);
  let coin = ITEM_COIN_OVERRIDE[itemId];
  if (!coin) coin = pc % 100 === 0 ? "po" : pc % 10 === 0 ? "pp" : "pc";
  return { price: Math.max(pc > 0 ? 1 : 0, Math.round(pc / COIN_VALUE_IN_PC[coin])), coin };
}

const SHOP_TYPES = {
  herrero: {
    name: "Herrero",
    // Stock realista de pueblo pequeño: pocas armas básicas, sin objetos magicos
    defaultItems: [
      ["espada-corta", 2], ["daga", 4], ["hacha-mano", 2], ["lanza", 2], ["maza", 1],
      ["arco-corto", 1], ["flecha", 40], ["armadura-cuero", 1], ["escudo", 1],
    ],
  },
  boticario: {
    name: "Boticario",
    // Casi nada de pociones - un pueblo pequeño no tiene boticario surtido
    defaultItems: [
      ["pocion-curacion", 1], ["antitoxina", 1], ["utiles-sanador", 1], ["aceite-frasco", 3], ["vela", 5],
    ],
  },
  tienda_general: {
    name: "Tienda General",
    // Lo mas surtido - objetos cotidianos y baratos
    defaultItems: [
      ["antorcha", 10], ["racion", 10], ["cuerda-canamo", 3], ["mochila", 2], ["odre", 2],
      ["petate", 2], ["saco", 3], ["yesquero", 4], ["pinchos-hierro", 5], ["cerradura", 1],
    ],
  },
  mercader_magico: {
    name: "Mercader Mágico",
    // No deberia existir en pueblos pequeños - dejar vacio o casi
    defaultItems: [
      ["pergamino-conjuro-n1", 1],
    ],
  },
  establos: {
    name: "Establos",
    defaultItems: [
      ["poni", 1], ["burro-mula", 1], ["silla-monta", 1], ["alimento-animal", 10], ["establo", 10],
    ],
  },
  taberna: {
    name: "Taberna",
    // El Old Boar Inn de Garon - sencillo pero con lo basico cubierto
    defaultItems: [
      ["cerveza-garon", 99], ["vino-barato", 20], ["pan-hogaza", 10], ["queso-cuna", 5], ["comida-pobre", 20],
      ["comida-comun", 10], ["habitacion-comun", 10], ["habitacion-decente", 4],
      ["racion", 6],
    ],
  },
};

// Shop state in Firestore: { openShops: ["herrero", "boticario"], shopStock: { "herrero": { "espada-larga": {qty: 5, price: 15} } } }
const SHOP_DOC = doc(db, "campana", "tienda-2024");

async function loadShopState() {
  try {
    const snap = await getDoc(SHOP_DOC);
    return snap.exists() ? snap.data() : { openShops: [], shopStock: {} };
  } catch(e) { return { openShops: [], shopStock: {} }; }
}

async function saveShopState(shopState) {
  try {
    await cloudWrite(SHOP_DOC, shopState);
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
      await cloudWrite(STATE_DOC, {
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

// Reinicio de inventario ordenado por el DM: si el personaje guardado no tiene esta marca,
// su inventario, equipo y monedas se reemplazan una vez por los de initialCharacters.
// Para volver a reiniciar a alguien, cambia su fecha.
const INVENTORY_RESET = { kelsier: "2026-12-07", gromar: "2026-12-07", kolin: "2026-12-08" };
function mergeRemoteState(saved) {
  if (!saved?.characters) return { characters: clone(initialCharacters), activity: {} };
  const characters = initialCharacters.map((initial) => {
    let stored = saved.characters.find((item) => item.id === initial.id);
    if (!stored) return clone(initial);
    const reset = INVENTORY_RESET[initial.id];
    if (reset && stored.inventoryReset !== reset) {
      stored = { ...stored, inventory: clone(initial.inventory), equipped: clone(initial.equipped || []),
        offHand: null, currency: clone(initial.currency), inventoryReset: reset };
    }
    return {
      ...clone(initial),
      ...stored,
      story: initial.story,
      condition: migrateCondition(initial.id, stored.condition, initial.condition),
      memories: clone(initial.memories),
      stats: { ...initial.stats, ...stored.stats },
      attributes: { ...initial.attributes, ...stored.attributes },
      inventory: mergeInventory(initial.id, initial.inventory, stored.inventory || []),
      ...normalizeEquipment(stored.equipped ?? clone(initial.equipped || []), mergeInventory(initial.id, initial.inventory, stored.inventory || [])),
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
  "ring-left": "Anillo izquierdo", "ring-right": "Anillo derecho", ring: "Anillo", arms: "Brazos", eyes: "Ojos", other: "Otro",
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

// ══════════════════════════════════════════════════════════════════
// EQUIPO — Manual del Jugador 2024 (capitulo 6). Pesos en lb (la app los guarda asi),
// precios en PO. Alcances en metros, como en el libro en espanol.
// ══════════════════════════════════════════════════════════════════
const PHB_2024 = "Manual del Jugador 2024";
// Armas: [id, nombre, dano, propiedades, maestria, peso lb, precio PO]
const WEAPONS_2024 = [
  // Cuerpo a cuerpo sencillas
  ["baston", "Bastón", "1d6 contundente", "Versátil (1d8)", "Derribar", 4, 0.2],
  ["daga", "Daga", "1d4 perforante", "Arrojadiza (alcance 6/18), ligera, sutil", "Mellar", 1, 2],
  ["garrote", "Garrote", "1d4 contundente", "Ligero", "Ralentizar", 2, 0.1],
  ["garrote-grande", "Garrote grande", "1d8 contundente", "A dos manos", "Empujar", 10, 0.2],
  ["hacha-mano", "Hacha de mano", "1d6 cortante", "Arrojadiza (alcance 6/18), ligera", "Molestar", 2, 5],
  ["hoz", "Hoz", "1d4 cortante", "Ligera", "Mellar", 2, 1],
  ["jabalina", "Jabalina", "1d6 perforante", "Arrojadiza (alcance 9/36)", "Ralentizar", 2, 0.5],
  ["lanza", "Lanza", "1d6 perforante", "Arrojadiza (alcance 6/18), versátil (1d8)", "Debilitar", 3, 1],
  ["martillo-ligero", "Martillo ligero", "1d4 contundente", "Arrojadizo (alcance 6/18), ligero", "Mellar", 2, 2],
  ["maza", "Maza", "1d6 contundente", "", "Debilitar", 4, 5],
  // A distancia sencillas
  ["arco-corto", "Arco corto", "1d6 perforante", "A dos manos, munición (alcance 24/96; flecha)", "Molestar", 2, 25],
  ["ballesta-ligera", "Ballesta ligera", "1d8 perforante", "A dos manos, munición (alcance 24/96; virote), recarga", "Ralentizar", 5, 25],
  ["dardo", "Dardo", "1d4 perforante", "Arrojadizo (alcance 6/18), sutil", "Molestar", 0.25, 0.05],
  ["honda", "Honda", "1d4 contundente", "Munición (alcance 9/36; proyectil)", "Ralentizar", 0, 0.1],
  // Cuerpo a cuerpo marciales
  ["alabarda", "Alabarda", "1d10 cortante", "A dos manos, gran alcance, pesada", "Hender", 6, 20],
  ["cimitarra", "Cimitarra", "1d6 cortante", "Ligera, sutil", "Mellar", 3, 25],
  ["espada-corta", "Espada corta", "1d6 perforante", "Ligera, sutil", "Molestar", 2, 10],
  ["espada-larga", "Espada larga", "1d8 cortante", "Versátil (1d10)", "Debilitar", 3, 15],
  ["espadon", "Espadón", "2d6 cortante", "A dos manos, pesado", "Rozar", 6, 50],
  ["estoque", "Estoque", "1d8 perforante", "Sutil", "Molestar", 2, 25],
  ["guja", "Guja", "1d10 cortante", "A dos manos, gran alcance, pesada", "Rozar", 6, 20],
  ["gran-hacha", "Hacha a dos manos", "1d12 cortante", "A dos manos, pesada", "Hender", 7, 30],
  ["hacha-guerra", "Hacha de guerra", "1d8 cortante", "Versátil (1d10)", "Derribar", 4, 10],
  ["lanza-caballeria", "Lanza de caballería", "1d10 perforante", "A dos manos (salvo montado), gran alcance, pesada", "Derribar", 6, 10],
  ["latigo", "Látigo", "1d4 cortante", "Gran alcance, sutil", "Ralentizar", 3, 2],
  ["lucero-alba", "Lucero del alba", "1d8 perforante", "", "Debilitar", 4, 15],
  ["flagelo", "Mangual", "1d8 contundente", "", "Debilitar", 2, 10],
  ["martillo-guerra", "Martillo de guerra", "1d8 contundente", "Versátil (1d10)", "Empujar", 5, 15],
  ["maza-dos-manos", "Maza a dos manos", "2d6 contundente", "A dos manos, pesada", "Derribar", 10, 10],
  ["pica", "Pica", "1d10 perforante", "A dos manos, gran alcance, pesada", "Empujar", 18, 5],
  ["pico-guerra", "Pico de guerra", "1d8 perforante", "Versátil (1d10)", "Debilitar", 2, 5],
  ["tridente", "Tridente", "1d8 perforante", "Arrojadizo (alcance 6/18), versátil (1d10)", "Derribar", 4, 5],
  // A distancia marciales
  ["arco-largo", "Arco largo", "1d8 perforante", "A dos manos, munición (alcance 45/180; flecha), pesado", "Ralentizar", 2, 50],
  ["ballesta-mano", "Ballesta de mano", "1d6 perforante", "Ligera, munición (alcance 9/36; virote), recarga", "Molestar", 3, 75],
  ["ballesta-pesada", "Ballesta pesada", "1d10 perforante", "A dos manos, munición (alcance 30/120; virote), pesada, recarga", "Empujar", 18, 50],
  ["cerbatana", "Cerbatana", "1 perforante", "Munición (alcance 7,5/30; dardo), recarga", "Molestar", 1, 10],
  ["mosquete", "Mosquete", "1d12 perforante", "A dos manos, munición (alcance 12/36; bala), recarga", "Ralentizar", 10, 500],
  ["pistola", "Pistola", "1d10 perforante", "Munición (alcance 9/27; bala), recarga", "Molestar", 3, 250],
];
const WEAPON_ITEMS_2024 = WEAPONS_2024.map(([id, name, damage, props, mastery, lb, po]) =>
  [id, name, "Equipo", lb, po, `${damage}.${props ? ` ${props}.` : ""} Maestría: ${mastery}.`, PHB_2024]);

// Objetos mágicos de la Guía del Dungeon Master 2024 (cap. 7).
// Formato: [id, nombre, rareza, sintonización, peso lb, regla breve, precio PO opcional]
// Rareza: c común, i infrecuente, r rara, mr muy rara, l legendaria, a artefacto, v variable.
// Sintonización: 0 no, 1 sí, o texto con quién puede sintonizarlo.
const DMG_2024 = "Guia del DM 2024";
const MAGIC_RARITY_2024 = {
  c: ["Comun", 100], i: ["Infrecuente", 400], r: ["Rara", 4000], mr: ["Muy rara", 40000],
  l: ["Legendaria", 200000], a: ["Artefacto", 0], v: ["Rareza variable", 0],
};
const MAGIC_CONSUMABLE_2024 = /^(pocion-|aceite-|pergamino-|polvo-|municion-|elixir-|abalorio-|perfume-|unguento-)/;
const MAGIC_2024 = [
  // ── Pociones, aceites y elixires ──
  ["pocion-aliento-fuego", "Pocion de aliento de fuego", "i", 0, 0.5, "Durante 1 hora, accion adicional: exhalas fuego a un objetivo a 9 m (salvacion de Des CD 13; 4d6 de fuego, mitad si la supera). Hasta 3 veces."],
  ["pocion-amistad-animal", "Pocion de amistad animal", "i", 0, 0.5, "Lanzas encantar animal de nivel 3 (CD 13)."],
  ["pocion-clarividencia", "Pocion de clarividencia", "r", 0, 0.5, "Efecto de clarividencia, sin concentracion."],
  ["pocion-crecimiento", "Pocion de crecimiento", "i", 0, 0.5, "Efecto agrandar de agrandar/reducir durante 10 minutos, sin concentracion."],
  ["pocion-encoger", "Pocion de encoger", "r", 0, 0.5, "Efecto reducir de agrandar/reducir durante 1d4 horas, sin concentracion."],
  ["pocion-entendimiento", "Pocion de entendimiento", "c", 0, 0.5, "Efecto de entender idiomas durante 1 hora."],
  ["pocion-forma-gaseosa", "Pocion de forma gaseosa", "r", 0, 0.5, "Forma gaseosa durante 1 hora, sin concentracion. Puedes terminarla con una accion adicional."],
  ["pocion-fuerza-gigante-escarcha", "Pocion de fuerza de gigante de escarcha", "r", 0, 0.5, "Tu Fuerza es 23 durante 1 hora (sin efecto si ya es mayor)."],
  ["pocion-fuerza-gigante-piedra", "Pocion de fuerza de gigante de piedra", "r", 0, 0.5, "Tu Fuerza es 23 durante 1 hora (sin efecto si ya es mayor)."],
  ["pocion-fuerza-gigante-fuego", "Pocion de fuerza de gigante de fuego", "r", 0, 0.5, "Tu Fuerza es 25 durante 1 hora (sin efecto si ya es mayor)."],
  ["pocion-fuerza-gigante-nubes", "Pocion de fuerza de gigante de las nubes", "mr", 0, 0.5, "Tu Fuerza es 27 durante 1 hora (sin efecto si ya es mayor)."],
  ["pocion-fuerza-gigante-tormenta", "Pocion de fuerza de gigante de las tormentas", "l", 0, 0.5, "Tu Fuerza es 29 durante 1 hora (sin efecto si ya es mayor)."],
  ["pocion-heroismo", "Pocion de heroismo", "r", 0, 0.5, "10 PG temporales durante 1 hora y efecto de bendecir durante ese tiempo, sin concentracion."],
  ["pocion-invisibilidad", "Pocion de invisibilidad", "r", 0, 0.5, "Invisible durante 1 hora. Termina antes si haces una tirada de ataque, infliges dano o lanzas un conjuro."],
  ["pocion-invisibilidad-mejorada", "Pocion de invisibilidad mejorada", "mr", 0, 0.5, "Invisible durante 1 hora, aunque ataques o lances conjuros."],
  ["pocion-invulnerabilidad", "Pocion de invulnerabilidad", "r", 0, 0.5, "Resistencia a todo el dano durante 1 minuto."],
  ["pocion-leer-mentes", "Pocion de leer mentes", "r", 0, 0.5, "Detectar pensamientos (CD 13) durante 10 minutos, sin concentracion."],
  ["pocion-longevidad", "Pocion de longevidad", "mr", 0, 0.5, "Tu edad fisica baja 1d6 + 6 anos (minimo 13). Cada pocion de longevidad posterior tiene un 10 % acumulativo de envejecerte en vez de rejuvenecerte."],
  ["pocion-pugilismo", "Pocion de pugilismo", "i", 0, 0.5, "Durante 10 minutos, tus ataques sin armas hacen 1d6 de dano de fuerza adicional."],
  ["pocion-resistencia", "Pocion de resistencia", "i", 0, 0.5, "Resistencia a un tipo de dano (lo elige el DM o al azar) durante 1 hora."],
  ["pocion-respirar-agua", "Pocion de respirar bajo el agua", "i", 0, 0.5, "Respiras bajo el agua durante 24 horas."],
  ["pocion-trepar", "Pocion de trepar", "c", 0, 0.5, "Velocidad trepando igual a tu velocidad durante 1 hora y ventaja en Fuerza (Atletismo) para trepar."],
  ["pocion-velocidad", "Pocion de velocidad", "mr", 0, 0.5, "Efecto de acelerar durante 1 minuto, sin concentracion y sin la somnolencia al terminar."],
  ["pocion-veneno", "Pocion de veneno", "i", 0, 0.5, "Trampa: parece una pocion beneficiosa. 4d6 de dano de veneno y salvacion de Con CD 13 o envenenado 1 hora."],
  ["pocion-vitalidad", "Pocion de vitalidad", "mr", 0, 0.5, "Elimina todo el cansancio y el estado envenenado. Durante 24 horas, cada dado de golpe que gastes recupera el maximo."],
  ["pocion-vuelo", "Pocion de vuelo", "mr", 0, 0.5, "Velocidad volando igual a tu velocidad durante 1 hora; puedes levitar."],
  ["elixir-salud-dmg", "Elixir de salud", "r", 0, 0.5, "Cura cualquier enfermedad y elimina los estados cegado, ensordecido, envenenado y paralizado."],
  ["aceite-afilado", "Aceite de afilado", "mr", 0, 0.5, "Cubre un arma cuerpo a cuerpo o 20 municiones no magicas, cortantes o perforantes: pasan a ser +3. Aplicarlo tarda 1 minuto."],
  ["aceite-etereidad", "Aceite de etereidad", "r", 0, 0.5, "Cubre a una criatura Mediana o menor: efecto de excursion eterea durante 1 hora."],
  ["aceite-escurridizo", "Aceite escurridizo", "i", 0, 0.5, "Sobre una criatura: libertad de movimiento durante 8 horas. Vertido en el suelo: efecto de grasa durante 8 horas."],

  // ── Pergaminos ──
  ["pergamino-conjuro-n2", "Pergamino de conjuro (nivel 2)", "i", 0, 0, "Si el conjuro esta en la lista de tu clase, lo lanzas leyendolo. CD 13, ataque +5. Se desintegra al usarlo."],
  ["pergamino-conjuro-n3", "Pergamino de conjuro (nivel 3)", "i", 0, 0, "Si el conjuro esta en la lista de tu clase, lo lanzas leyendolo. CD 15, ataque +7. Se desintegra al usarlo."],
  ["pergamino-conjuro-n4", "Pergamino de conjuro (nivel 4)", "r", 0, 0, "Si el conjuro esta en la lista de tu clase, lo lanzas leyendolo. CD 15, ataque +7. Se desintegra al usarlo."],
  ["pergamino-conjuro-n5", "Pergamino de conjuro (nivel 5)", "r", 0, 0, "Si el conjuro esta en la lista de tu clase, lo lanzas leyendolo. CD 17, ataque +9. Se desintegra al usarlo."],
  ["pergamino-conjuro-n6", "Pergamino de conjuro (nivel 6)", "mr", 0, 0, "Si el conjuro esta en la lista de tu clase, lo lanzas leyendolo. CD 17, ataque +9. Se desintegra al usarlo."],
  ["pergamino-conjuro-n7", "Pergamino de conjuro (nivel 7)", "mr", 0, 0, "Si el conjuro esta en la lista de tu clase, lo lanzas leyendolo. CD 18, ataque +10. Se desintegra al usarlo."],
  ["pergamino-conjuro-n8", "Pergamino de conjuro (nivel 8)", "mr", 0, 0, "Si el conjuro esta en la lista de tu clase, lo lanzas leyendolo. CD 18, ataque +10. Se desintegra al usarlo."],
  ["pergamino-conjuro-n9", "Pergamino de conjuro (nivel 9)", "l", 0, 0, "Si el conjuro esta en la lista de tu clase, lo lanzas leyendolo. CD 19, ataque +11. Se desintegra al usarlo."],
  ["pergamino-proteccion", "Pergamino de proteccion", "r", 0, 0, "Contra un tipo de criatura (lo elige el DM o al azar). Accion de magia: durante 5 minutos esas criaturas no pueden acercarse a ti a menos de 1,5 m ni afectarte desde ahi."],
  ["pergamino-invocar-titan", "Pergamino de invocar titan", "l", 0, 0, "Accion de magia: aparece el titan nombrado en el pergamino. No esta bajo tu control."],

  // ── Municion y polvos ──
  ["municion-mas-1", "Municion +1", "i", 0, 0.05, "+1 a ataque y dano. Pierde la magia al impactar."],
  ["municion-mas-2", "Municion +2", "r", 0, 0.05, "+2 a ataque y dano. Pierde la magia al impactar."],
  ["municion-mas-3", "Municion +3", "mr", 0, 0.05, "+3 a ataque y dano. Pierde la magia al impactar."],
  ["municion-asesina", "Municion asesina", "mr", 0, 0.05, "Contra un tipo de criatura: salvacion de Con CD 17 o 6d10 de dano de fuerza adicional (mitad si la supera). Luego pierde la magia."],
  ["municion-poderosa", "Municion poderosa", "c", 0, 0.05, "La criatura impactada hace una salvacion de Fue CD 10 o queda derribada."],
  ["polvo-desaparicion", "Polvo de desaparicion", "i", 0, 0, "Un uso. Tu y las criaturas y objetos a 3 m sois invisibles 2d4 minutos. Termina para quien ataque, haga dano o lance un conjuro."],
  ["polvo-estornudar", "Polvo de estornudar y atragantarse", "i", 0, 0, "Trampa con aspecto de polvo de desaparicion. Todos a 9 m, tu incluido: salvacion de Con CD 15 o estornudan incapacitados."],
  ["polvo-sequedad", "Polvo de sequedad", "i", 0, 0, "1d6 + 4 pizcas. Una pizca convierte un cubo de agua de 4,5 m en una bolita; contra un elemental de agua causa 10d6 de dano necrotico (salvacion de Con CD 13)."],
  ["unguento-keoghtom", "Unguento de Keoghtom", "i", 0, 0.5, "1d4 + 1 dosis. Accion de utilizar: recuperas 2d8 + 2 PG y termina el estado envenenado."],
  ["abalorio-nutricion", "Abalorio de nutricion", "c", 0, 0, "Al tragarlo, alimenta como un dia de raciones."],
  ["abalorio-refrigerio", "Abalorio de refrigerio", "c", 0, 0, "Convierte medio litro de liquido en agua potable fresca."],
  ["perfume-embelesador", "Perfume embelesador", "c", 0, 0, "Un uso, 1 hora: ventaja en Carisma (Engano y Persuasion) con criaturas a 1,5 m."],

  // ── Anillos ──
  ["anillo-almacenamiento-conjuros", "Anillo de almacenamiento de conjuros", "r", 1, 0, "Guarda hasta 5 niveles de conjuros. Cualquiera puede cargarlo; tu puedes lanzar los conjuros guardados."],
  ["anillo-caida-pluma", "Anillo de caida de pluma", "r", 1, 0, "Al caer, desciendes 18 m por asalto y no sufres dano por la caida."],
  ["anillo-calidez", "Anillo de calidez", "i", 1, 0, "Cuando sufres dano de frio, se reduce en 2d8. Tu y lo que llevas no sufris por temperaturas de -18 C o menos."],
  ["anillo-caminar-aguas", "Anillo de caminar sobre las aguas", "i", 0, 0, "Lanzas caminar sobre el agua, solo sobre ti."],
  ["anillo-carnero", "Anillo del carnero", "r", 1, 0, "3 cargas. Accion de magia: ataque de fuerza (2d10 por carga) que puede empujar al objetivo. Recupera 1d3 al amanecer."],
  ["anillo-comandar-elementales", "Anillo de comandar elementales", "l", 1, 0, "Vinculado a un plano elemental: dominio sobre sus elementales, resistencias y conjuros propios del elemento."],
  ["anillo-escudo-mental", "Anillo de escudo mental", "i", 1, 0, "Inmune a la magia que lee tus pensamientos, detecta si mientes o revela tu tipo de criatura."],
  ["anillo-estrellas-fugaces", "Anillo de estrellas fugaces", "mr", 1, 0, "Lanzas luces danzantes o luz. 6 cargas para esferas de rayos, estrellas fugaces y otros efectos. Recupera 1d6 al amanecer."],
  ["anillo-evasion", "Anillo de evasion", "r", 1, 0, "3 cargas. Reaccion: gasta 1 para superar una salvacion de Destreza fallada. Recupera 1d3 al amanecer."],
  ["anillo-influencia-animal", "Anillo de influencia animal", "r", 0, 0, "3 cargas: encantar animal, terror (solo bestias) o hablar con los animales. Recupera 1d3 al amanecer."],
  ["anillo-invisibilidad", "Anillo de invisibilidad", "l", 1, 0, "Accion de magia: te vuelves invisible hasta que lo termines (accion adicional) o te quites el anillo."],
  ["anillo-invocar-djinns", "Anillo de invocar djinns", "l", 1, 0, "Accion de magia: invocas a un djinn concreto que te sirve durante 1 hora."],
  ["anillo-libertad-accion", "Anillo de libertad de accion", "r", 1, 0, "El terreno dificil no te cuesta movimiento extra y la magia no puede reducir tu velocidad ni paralizarte o apresarte."],
  ["anillo-natacion", "Anillo de natacion", "i", 0, 0, "Velocidad nadando de 12 m."],
  ["anillo-proteccion", "Anillo de proteccion", "r", 1, 0, "+1 a la CA y a las tiradas de salvacion."],
  ["anillo-regeneracion", "Anillo de regeneracion", "mr", 1, 0, "Recuperas 1d6 PG cada 10 minutos si tienes al menos 1 PG; los miembros perdidos vuelven a crecer."],
  ["anillo-resistencia", "Anillo de resistencia", "r", 0, 0, "Resistencia a un tipo de dano segun la gema del anillo."],
  ["anillo-retorno-conjuros", "Anillo de retorno de conjuros", "l", 1, 0, "Ventaja en salvaciones contra conjuros. Si superas la de un conjuro de nivel 7 o menos, no te afecta; si solo te apuntaba a ti, puedes devolverlo con una reaccion."],
  ["anillo-salto", "Anillo de salto", "i", 1, 0, "Lanzas salto, solo sobre ti."],
  ["anillo-telequinesis", "Anillo de telequinesis", "mr", 1, 0, "Lanzas telequinesis desde el anillo."],
  ["anillo-tres-deseos", "Anillo de los tres deseos", "l", 0, 0, "3 cargas: lanzas deseo. Pierde la magia al gastar la ultima."],
  ["anillo-vision-rayos-x", "Anillo de vision de rayos X", "r", 1, 0, "Accion de magia: ves a traves de la materia solida hasta 9 m durante 1 minuto."],

  // ── Amuletos, talismanes y colgantes ──
  ["amuleto-salud", "Amuleto de salud", "r", 1, 0, "Tu Constitucion es 19 (sin efecto si ya es mayor)."],
  ["amuleto-prueba-deteccion", "Amuleto de prueba contra deteccion y localizacion", "i", 1, 0, "No puedes ser objetivo de magia de adivinacion ni percibido por sensores magicos de escudrinamiento."],
  ["amuleto-planos", "Amuleto de los planos", "mr", 1, 0, "Accion de magia: prueba de Int CD 15 para lanzar desplazamiento entre planos; si fallas, acabas en un lugar al azar."],
  ["amuleto-relojeria", "Amuleto de relojeria", "c", 0, 0, "En lugar de tirar el d20 de un ataque, puedes usar un 10. Una vez por amanecer."],
  ["amuleto-esquirla-oscura", "Amuleto de la esquirla oscura", "c", "un brujo", 0, "Canalizador de brujo. Una vez al dia puedes intentar lanzar un truco de brujo que no conozcas."],
  ["talismán-cerrar-heridas", "Periapto de cierre de heridas (talisman, amuleto)", "i", 1, 0, "Cuando tiras un dado de golpe para curarte, recuperas el doble. En las salvaciones contra muerte, un 9 o menos cuenta como 10. Lo llevaba el sacerdote dragon de la Ciudadela."],
  ["talisman-salud", "Talisman de salud", "i", 1, 0, "Accion de magia: recuperas 2d4 + 2 PG, una vez por amanecer. Ventaja en salvaciones contra el estado envenenado."],
  ["talisman-esfera", "Talisman de la esfera", "l", 1, 0, "Ventaja para controlar una esfera de aniquilacion y mas control sobre ella."],
  ["talisman-bien-puro", "Talisman del bien puro", "l", "un clerigo o paladin", 0, "Simbolo sagrado. Dana a infernales y muertos vivientes que lo tocan; cargas para abrir una grieta que se traga a criaturas malvadas."],
  ["talisman-mal-definitivo", "Talisman del mal definitivo", "l", 1, 0, "Simbolo del mal. Dana a quien no es infernal ni muerto viviente; cargas para destruir a criaturas buenas."],
  ["colgante-inmunidad-veneno", "Colgante de inmunidad al veneno", "r", 1, 0, "Inmunidad al dano de veneno y al estado envenenado."],
  ["medallón-pensamientos", "Medallon de los pensamientos", "i", 1, 0, "5 cargas: detectar pensamientos (CD 13). Recupera 1d4 al amanecer."],
  ["escarabajo-protector", "Escarabajo protector", "l", 1, 0, "+1 a la CA y ventaja contra conjuros. 12 cargas: reaccion para superar una salvacion fallada contra nigromancia o muertos vivientes."],

  // ── Armas ──
  ["arma-mas-1", "Arma +1", "i", 0, 0, "Cualquier arma: +1 a ataque y dano."],
  ["arma-mas-2", "Arma +2", "r", 0, 0, "Cualquier arma: +2 a ataque y dano."],
  ["arma-mas-3", "Arma +3", "mr", 0, 0, "Cualquier arma: +3 a ataque y dano."],
  ["arma-adamantina", "Arma adamantina", "i", 0, 0, "Arma cuerpo a cuerpo o municion de adamantina: cada impacto contra un objeto es un critico."],
  ["arma-advertencia", "Arma de advertencia", "i", 1, 0, "Tu y tus aliados a 9 m teneis ventaja en iniciativa y el arma os despierta cuando empieza un combate."],
  ["arma-plata", "Arma de plata", "c", 0, 0, "En un critico contra una criatura que ha cambiado de forma, hace un dado de dano adicional."],
  ["arma-feroz", "Arma feroz", "r", 0, 0, "2d6 de dano adicional en cada impacto, del mismo tipo que el arma."],
  ["arma-lanzaconjuro", "Arma lanzaconjuro", "v", 1, 0, "6 cargas: gasta 1 para lanzar su conjuro vinculado. Recupera 1d6 al amanecer. La rareza depende del nivel del conjuro."],
  ["matadragones", "Matadragones", "r", 0, 0, "+1 a ataque y dano; 3d6 de dano adicional contra dragones."],
  ["matagigantes", "Matagigantes", "r", 0, 0, "+1 a ataque y dano; contra gigantes, 2d6 adicional y salvacion de Fue CD 15 o derribado."],
  ["maza-castigadora", "Maza castigadora", "r", 0, 4, "+1 a ataque y dano, +3 contra automatas. Con un 20, 7 de dano contundente adicional, 14 si es un automata."],
  ["maza-terror", "Maza del terror", "r", 1, 4, "3 cargas. Accion de magia: ola de terror (salvacion de Sab CD 15 o asustado 1 minuto). Recupera 1d3 al amanecer."],
  ["maza-disruptiva", "Maza disruptiva", "r", 1, 4, "2d6 de dano radiante adicional a infernales y muertos vivientes; si les quedan 25 PG o menos, salvacion de Sab CD 15 o son destruidos."],
  ["daga-ponzona", "Daga de la ponzona", "r", 0, 1, "+1 a ataque y dano. Accion adicional: la hoja gotea veneno (2d10 de veneno y envenenado, salvacion de Con CD 15)."],
  ["espada-solar", "Espada solar", "r", 1, 3, "Hoja de luz: +2 a ataque y dano, dano radiante, 1d8 adicional contra muertos vivientes. Da luz."],
  ["espada-respuesta", "Espada de la respuesta", "l", 1, 3, "+3 a ataque y dano. Reaccion: atacas con ventaja a quien te dane a tu alcance, ignorando resistencias e inmunidades."],
  ["espada-venganza", "Espada de la venganza", "i", 1, 3, "+1 a ataque y dano. Maldita: no quieres deshacerte de ella y tienes desventaja con otras armas."],
  ["espada-danzarina", "Espada danzarina", "mr", 1, 3, "Accion adicional: la sueltas y flota atacando sola hasta 4 veces antes de volver."],
  ["espada-hoja-afilada", "Espada de hoja afilada", "mr", 1, 3, "Dano maximo contra objetos. Con un 20, 14 de dano cortante adicional y 1 nivel de cansancio."],
  ["espada-hiriente", "Espada hiriente", "r", 1, 3, "2d6 de dano necrotico adicional; salvacion de Con CD 15 o no recupera PG durante 1 hora."],
  ["espada-ladrona-vida", "Espada ladrona de vida", "r", 1, 3, "Con un 20, 15 de dano necrotico adicional y ganas esos PG temporales. No afecta a automatas ni muertos vivientes."],
  ["espada-tocada-luna", "Espada tocada por la luna", "c", 0, 3, "En la oscuridad, la hoja desnuda brilla con luz de luna."],
  ["espada-vorpal", "Espada vorpal", "l", 1, 3, "+3 a ataque y dano; ignora la resistencia al dano cortante; con un 20 puede decapitar."],
  ["filo-fortuna", "Filo de la fortuna", "l", 1, 3, "+1 a ataque y dano y a las salvaciones; puede repetir una tirada al dia y guarda cargas de deseo."],
  ["defensora", "Defensora", "l", 1, 3, "+3 a ataque y dano. En tu primer ataque de cada turno puedes pasar parte o todo el bonificador a tu CA."],
  ["vengadora-sagrada", "Vengadora sagrada", "l", "un paladin", 3, "+3 a ataque y dano; 2d10 radiante contra infernales y muertos vivientes; aura de ventaja contra conjuros."],
  ["hoja-lunar", "Hoja lunar", "l", 1, 3, "Arma con runas que otorgan bonificador y propiedades; pasa de generacion en generacion."],
  ["hierro-escarcha", "Hierro de escarcha", "mr", 1, 3, "1d6 de dano de frio adicional y resistencia al fuego. Da luz bajo cero y puede apagar las llamas no magicas a 9 m."],
  ["ladrona-nueve-vidas", "Ladrona de nueve vidas", "mr", 1, 0, "+2 a ataque y dano. 1d8 + 1 cargas: con un 20, un objetivo con menos de 100 PG hace salvacion de Con CD 15 o muere."],
  ["hacha-berserker", "Hacha berserker", "r", 1, 7, "+1 a ataque y dano y +1 PG maximo por nivel. Maldita: no quieres soltarla y tienes desventaja con otras armas."],
  ["martillo-rayos", "Martillo de rayos", "l", 1, 5, "+1 a ataque y dano. 5 cargas: al lanzarlo y acertar, el objetivo y las criaturas a 9 m hacen salvacion de Con CD 17 o quedan aturdidos."],
  ["martillo-arrojadizo-enano", "Martillo arrojadizo enano", "mr", "un enano o quien tenga sintonia con un cinturon enano", 5, "+3 a ataque y dano. Arrojadizo (6/18 m), vuelve a tu mano. Lanzado: 1d8 de fuerza adicional, 2d8 contra gigantes."],
  ["garra-silvana", "Garra silvana", "c", 1, 1, "Cimitarra, daga, espada corta, estoque, hoz o lanza. Entiendes la comunicacion no escrita de los feericos y ellos la tuya. Accion de magia: lanzas mensaje, una vez por amanecer."],
  ["arco-energia", "Arco de energia", "mr", 1, 2, "+1 a ataque y dano. Crea sus propias flechas, que hacen dano de fuerza y dan luz. Puede formar una escalera de flechas, apresar al objetivo (salvacion de Fue CD 15) o teletransportarlo junto a ti."],
  ["arco-juramentado", "Arco juramentado", "mr", 1, 2, "Nombras a un enemigo jurado (hasta que muera o 7 dias): ventaja al atacarlo a distancia y 3d6 de dano perforante adicional."],
  ["baston-acrobata", "Baston de acrobata", "mr", 1, 4, "+2 a ataque y dano. Da luz verde tenue. Accion adicional: se convierte en vara de 15 cm, pertiga de 3 m o baston, con propiedades segun la forma."],
  ["cimitarra-velocidad", "Cimitarra de velocidad", "mr", 1, 3, "+2 a ataque y dano; ataque adicional como accion adicional."],
  ["garrote-grande-atronador", "Garrote grande atronador", "mr", 1, 10, "Tu Fuerza es 20 (sin efecto si ya es mayor). 1d8 de dano de trueno adicional. Accion de magia: cono atronador de 9 m (salvacion de Fue CD 15 o derribado) o terremoto de 15 m de radio."],
  ["jabalina-relampago", "Jabalina del relampago", "i", 0, 2, "Al lanzarla se convierte en un relampago en linea (4d6 de rayo, salvacion de Des CD 13). Una vez por amanecer."],
  ["tridente-comandar-peces", "Tridente de comandar peces", "i", 1, 4, "3 cargas: dominar bestia (CD 15) sobre una bestia con velocidad nadando. Recupera 1d3 al amanecer."],

  // ── Armaduras y escudos ──
  ["armadura-mas-1", "Armadura +1", "r", 0, 0, "Cualquier armadura: +1 a la CA."],
  ["armadura-mas-2", "Armadura +2", "mr", 0, 0, "Cualquier armadura: +2 a la CA."],
  ["armadura-mas-3", "Armadura +3", "l", 0, 0, "Cualquier armadura: +3 a la CA."],
  ["armadura-cuero-mas-1", "Armadura de cuero +1", "r", 0, 10, "CA 12 + modificador de Destreza."],
  ["malla-elfica", "Malla elfica", "r", 0, 20, "Camisa de malla o cota de malla: +1 a la CA. Se considera que tienes entrenamiento con ella aunque no lo tengas."],
  ["armadura-adamantina", "Armadura adamantina", "i", 0, 0, "Armadura media o pesada: los impactos criticos contra ti se convierten en impactos normales."],
  ["armadura-mithral", "Armadura de mithral", "i", 0, 0, "Armadura media o pesada: sin requisito de Fuerza ni desventaja en Sigilo."],
  ["armadura-marinero", "Armadura de marinero", "i", 0, 0, "Velocidad nadando igual a tu velocidad. Si empiezas tu turno bajo el agua con 0 PG, recuperas 1d4 PG, una vez por amanecer."],
  ["armadura-resistencia", "Armadura de resistencia", "r", 1, 0, "Resistencia a un tipo de dano (lo elige el DM o al azar)."],
  ["armadura-vulnerabilidad", "Armadura de vulnerabilidad", "r", 1, 0, "Resistencia a un tipo de dano fisico. Maldita: vulnerabilidad a los otros dos."],
  ["armadura-invulnerabilidad", "Armadura de invulnerabilidad", "l", 1, 65, "Resistencia al dano contundente, cortante y perforante. Accion de magia: inmune a ellos 10 minutos, una vez por amanecer."],
  ["armadura-placas-etereidad", "Armadura de placas de etereidad", "l", 1, 65, "Accion de magia: excursion eterea. Una vez por amanecer."],
  ["armadura-demoniaca", "Armadura demoniaca", "mr", 1, 65, "+1 a la CA, hablas abisal y tus ataques sin armas hacen 1d8 cortante con +1 a ataque y dano. Maldita: no puedes quitartela."],
  ["armadura-placas-enana", "Armadura de placas enana", "mr", 0, 65, "+2 a la CA. Reaccion: si te desplazan por el suelo, reduces la distancia hasta 3 m."],
  ["armadura-quita-pon", "Armadura de quita y pon", "c", 0, 0, "Puedes quitartela con una accion de magia."],
  ["armadura-rescoldos", "Armadura de rescoldos", "c", 0, 0, "Desprende volutas de humo inofensivas y sin olor."],
  ["armadura-resplandeciente", "Armadura resplandeciente", "c", 0, 0, "No se ensucia nunca."],
  ["armadura-lanzaconjuro", "Armadura lanzaconjuro", "v", 1, 0, "Guarda un conjuro que puedes lanzar desde la armadura. La rareza depende del nivel del conjuro."],
  ["malla-ifrit", "Malla de ifrit", "l", 1, 55, "+3 a la CA, inmunidad al fuego y entiendes el primordial."],
  ["cota-escamas-dragon", "Cota de escamas de dragon", "mr", 1, 45, "+1 a la CA, ventaja en salvaciones contra ataques de aliento de dragones y resistencia segun el dragon."],
  ["escudo-mas-1", "Escudo +1", "i", 0, 6, "+1 a la CA ademas del escudo."],
  ["escudo-mas-2", "Escudo +2", "r", 0, 6, "+2 a la CA ademas del escudo."],
  ["escudo-mas-3", "Escudo +3", "mr", 0, 6, "+3 a la CA ademas del escudo."],
  ["escudo-animado", "Escudo animado", "mr", 1, 6, "Accion adicional: flota a tu lado y te protege sin ocupar la mano durante 1 minuto."],
  ["escudo-centinela", "Escudo centinela", "i", 0, 6, "Ventaja en iniciativa y en Sabiduria (Percepcion)."],
  ["escudo-atraer-proyectiles", "Escudo de atraer proyectiles", "r", 1, 6, "Resistencia al dano de ataques con armas a distancia. Maldito: los que apuntan a criaturas a 3 m de ti van contra ti."],
  ["escudo-caballero", "Escudo de caballero", "mr", 1, 6, "+2 a la CA ademas del escudo. Reaccion: campo protector de 1,5 m contra un ataque o area, una vez por amanecer. Al atacar puedes golpear con el escudo: 2d6 + 2 + Fue de dano de fuerza."],
  ["escudo-guarda-conjuros", "Escudo de guarda contra conjuros", "mr", 1, 6, "Ventaja en salvaciones contra conjuros y efectos magicos; los ataques de conjuro tienen desventaja contra ti."],
  ["escudo-expresivo", "Escudo expresivo", "c", 0, 6, "Accion adicional: cambias la expresion de la cara esculpida."],

  // ── Bastones, varas y varitas ──
  ["baston-curacion", "Baston de curacion", "r", "un bardo, clerigo o druida", 4, "10 cargas: curar heridas, restablecimiento menor o curar heridas en masa."],
  ["baston-enjambre-insectos", "Baston de enjambre de insectos", "r", "un bardo, clerigo, druida, brujo, hechicero o mago", 4, "Cargas: plaga de insectos y nube de insectos que oscurece."],
  ["baston-escarcha", "Baston de escarcha", "mr", "un brujo, druida, hechicero o mago", 4, "Resistencia al frio; cargas: cono de frio, nube de niebla, tormenta de hielo, muro de hielo."],
  ["baston-fuego", "Baston de fuego", "mr", "un brujo, druida, hechicero o mago", 4, "Resistencia al fuego; cargas: manos ardientes, bola de fuego, muro de fuego."],
  ["baston-impacto", "Baston de impacto", "mr", 1, 4, "+3 a ataque y dano; gasta cargas para dano de fuerza adicional."],
  ["baston-piton", "Baston de la piton", "i", 1, 4, "Accion de magia: se convierte en una serpiente constrictora gigante que te obedece."],
  ["baston-vibora", "Baston de la vibora", "i", 1, 4, "Accion adicional: cabeza de serpiente durante 1 minuto; puedes atacar con ella (competencia + Sab): 1d6 perforante y 3d6 de veneno."],
  ["baston-flores", "Baston de las flores", "c", 0, 4, "10 cargas: haces brotar una flor inofensiva. Recupera 1d6 + 4 al amanecer."],
  ["baston-llamada-ave", "Baston de llamada de ave", "c", 0, 4, "10 cargas: imita el canto de un ave, audible a 36 m. Recupera 1d6 + 4 al amanecer."],
  ["baston-bosques", "Baston de los bosques", "r", 1, 4, "+2 a ataque, dano y ataques de conjuro. 6 cargas: encantar animal, hablar con los animales, piel robliza, pasar sin rastro, muro de espinas y mas. Se convierte en arbol."],
  ["baston-magos", "Baston de los magos", "l", "un brujo, hechicero o mago", 4, "+2 a ataque, dano y ataques de conjuro. 50 cargas de conjuros. Ventaja contra conjuros y puede absorberlos con una reaccion."],
  ["baston-marchitamiento", "Baston de marchitamiento", "r", 1, 4, "3 cargas: 2d10 de dano necrotico adicional y desventaja en pruebas de Fue o Con."],
  ["baston-poder", "Baston de poder", "mr", "un brujo, hechicero o mago", 4, "+2 a ataque, dano, CA, salvaciones y ataques de conjuro. 20 cargas de conjuros."],
  ["baston-truenos-relampagos", "Baston de truenos y relampagos", "mr", 1, 4, "+2 a ataque y dano. Propiedades de trueno y relampago, cada una una vez por amanecer; el golpe atronador puede aturdir (salvacion de Con CD 17)."],
  ["baston-adorno", "Baston del adorno", "c", 0, 4, "Hasta tres objetos diminutos (0,5 kg cada uno) flotan sobre la punta."],
  ["baston-cautivador", "Baston del cautivador", "r", "un bardo, clerigo, druida, brujo, hechicero o mago", 4, "10 cargas: entender idiomas, hechizar persona u orden imperiosa. Devuelve o resiste encantamientos dirigidos a ti. Recupera 1d8 + 2 al amanecer."],
  ["baston-lanzaconjuro", "Baston lanzaconjuro", "v", "un lanzador de conjuros", 4, "6 cargas: gasta 1 para lanzar su conjuro vinculado. Recupera 1d6 al amanecer. La rareza depende del nivel del conjuro."],
  ["cayado-veterano", "Cayado del veterano", "c", 0, 4, "Accion adicional: se transforma en una espada larga corriente o vuelve a ser baston."],
  ["vara-absorcion", "Vara de la absorcion", "mr", 1, 2, "Reaccion: absorbes un conjuro dirigido solo a ti y guardas su energia para tus conjuros."],
  ["vara-alerta", "Vara de la alerta", "mr", 1, 2, "Ventaja en Percepcion e iniciativa. Lanza detectar magia, detectar el bien y el mal, venenos y ver invisibilidad. Clavada, protege a tu grupo."],
  ["vara-resurreccion", "Vara de la resurreccion", "l", 1, 2, "5 cargas: curar (1 carga) o resurreccion (5 cargas). Recupera 1 al amanecer."],
  ["vara-seguridad", "Vara de la seguridad", "mr", 0, 2, "Accion de magia: te lleva con hasta 199 criaturas a un semiplano seguro."],
  ["vara-pacto-1", "Vara del pacto +1", "i", "un brujo", 2, "+1 a ataques de conjuro y CD de tus conjuros de brujo; recupera un espacio de pacto una vez al dia."],
  ["vara-pacto-2", "Vara del pacto +2", "r", "un brujo", 2, "+2 a ataques de conjuro y CD de tus conjuros de brujo; recupera un espacio de pacto una vez al dia."],
  ["vara-pacto-3", "Vara del pacto +3", "mr", "un brujo", 2, "+3 a ataques de conjuro y CD de tus conjuros de brujo; recupera un espacio de pacto una vez al dia."],
  ["vara-tentaculos", "Vara de tentaculos", "r", 1, 2, "Accion de magia: tres ataques (+9) a 4,5 m, 1d6 psiquico cada uno. Si los tres dan al mismo objetivo, salvacion de Des CD 15 o apresado."],
  ["vara-inamovible", "Vara inamovible", "i", 0, 2, "Accion de utilizar: pulsas el boton y queda fija en el aire. Aguanta hasta 4000 kg."],
  ["cetro-mando", "Cetro de mando", "r", 1, 2, "Accion de magia: criaturas a 36 m hacen salvacion de Sab CD 15 o quedan encantadas 8 horas."],
  ["cetro-poder-senorial", "Cetro de poder senorial", "l", 1, 2, "+3 a ataque y dano; botones que lo convierten en otras armas y herramientas."],
  ["varita-atadura", "Varita de atadura", "r", 1, 1, "7 cargas: inmovilizar persona (2) o inmovilizar monstruo (5), CD 17. Recupera 1d6 + 1 al amanecer."],
  ["varita-bolas-fuego", "Varita de bolas de fuego", "r", "un lanzador de conjuros", 1, "7 cargas: bola de fuego (CD 15), +1 nivel por carga extra (hasta 3)."],
  ["varita-deteccion-magica", "Varita de deteccion magica", "i", 0, 1, "3 cargas: detectar magia. Recupera 1d3 al amanecer."],
  ["varita-detectar-enemigos", "Varita de detectar enemigos", "r", 1, 1, "7 cargas. Accion de magia: 1 minuto sabes la direccion, no la distancia, de la criatura hostil mas cercana a 18 m."],
  ["varita-direccion", "Varita de direccion", "c", 0, 1, "3 cargas: crea musica de orquesta al compas de tus gestos."],
  ["varita-maravillas", "Varita de las maravillas", "r", 1, 1, "7 cargas: efecto aleatorio en un punto a 36 m (desde conjuros a mariposas)."],
  ["varita-mago-guerra-1", "Varita del mago de guerra +1", "i", "un lanzador de conjuros", 1, "+1 a tus ataques de conjuro; ignoras la media cobertura."],
  ["varita-mago-guerra-2", "Varita del mago de guerra +2", "r", "un lanzador de conjuros", 1, "+2 a tus ataques de conjuro; ignoras la media cobertura."],
  ["varita-mago-guerra-3", "Varita del mago de guerra +3", "mr", "un lanzador de conjuros", 1, "+3 a tus ataques de conjuro; ignoras la media cobertura."],
  ["varita-terror", "Varita del terror", "r", 1, 1, "7 cargas: orden imperiosa (1; huye o postrate) o terror en cono de 18 m (3), CD 15. Recupera 1d6 + 1 al amanecer."],
  ["varita-paralisis", "Varita de paralisis", "r", "un lanzador de conjuros", 1, "7 cargas: rayo que paraliza 1 minuto (salvacion de Con CD 15)."],
  ["varita-pirotecnia", "Varita de pirotecnia", "c", 0, 1, "7 cargas: estallido inofensivo de luz de colores a 36 m."],
  ["varita-polimorfar", "Varita de polimorfar", "mr", "un lanzador de conjuros", 1, "7 cargas: polimorfar (CD 15)."],
  ["varita-proyectiles-magicos", "Varita de proyectiles magicos", "i", 0, 1, "7 cargas: proyectil magico, +1 nivel por carga extra (hasta 3)."],
  ["varita-relampagos", "Varita de relampagos", "r", "un lanzador de conjuros", 1, "7 cargas: relampago (CD 15), +1 nivel por carga extra (hasta 3)."],
  ["varita-secretos", "Varita de secretos", "i", 0, 1, "3 cargas: te indica trampas y puertas secretas a 9 m. Recupera 1d3 al amanecer."],
  ["varita-telarana", "Varita de telarana", "i", "un lanzador de conjuros", 1, "7 cargas: telarana (CD 13)."],

  // ── Ropa, capas, botas y guantes ──
  ["alas-vuelo", "Alas de vuelo", "r", 1, 1, "Accion de magia: la capa se vuelve alas; velocidad volando 18 m durante 1 hora. Luego 1d12 horas sin usarlas."],
  ["capa-aracnida", "Capa aracnida", "mr", 1, 1, "Resistencia al veneno y las telaranas no te atrapan. Lanzas telarana (CD 13) del doble de tamano, una vez por amanecer."],
  ["capa-desplazamiento", "Capa de desplazamiento", "r", 1, 1, "Los ataques contra ti tienen desventaja. Si recibes dano, deja de funcionar hasta tu siguiente turno."],
  ["capa-elfica", "Capa elfica", "i", 1, 1, "Las pruebas de Sabiduria para percibirte tienen desventaja y tu tienes ventaja en Destreza (Sigilo)."],
  ["capa-invisibilidad", "Capa de invisibilidad", "l", 1, 1, "3 cargas. Accion de magia: te pones la capucha y eres invisible 1 hora. Recupera 1d3 al amanecer."],
  ["capa-manteraya", "Capa de la mantarraya", "i", 1, 1, "Respiras bajo el agua y tienes velocidad nadando de 18 m."],
  ["capa-muchas-modas", "Capa de muchas modas", "c", 0, 1, "Accion adicional: cambia de estilo, color o aspecto, pero siempre es una capa."],
  ["capa-murcielago", "Capa de murcielago", "r", 1, 1, "Ventaja en Sigilo; en penumbra u oscuridad vuelas a 12 m; puedes transformarte en murcielago."],
  ["capa-proteccion", "Capa de proteccion", "i", 1, 1, "+1 a la CA y a las tiradas de salvacion."],
  ["capa-charlatan", "Capa del charlatan", "r", 0, 1, "Lanzas puerta dimensional una vez al dia y dejas una nube de humo."],
  ["manto-naturaleza", "Manto de la naturaleza", "i", "un druida o explorador", 1, "Cambia de color para confundirse con el terreno. Canalizador de druida y explorador. En zona ligeramente oscura, te escondes como accion adicional."],
  ["manto-resistencia-conjuros", "Manto de resistencia a conjuros", "r", 1, 1, "Ventaja en salvaciones contra conjuros."],
  ["tunica-colores-hipnoticos", "Tunica de colores hipnoticos", "mr", 1, 4, "3 cargas. Accion de magia: desventaja para atacarte y las criaturas a 9 m hacen salvacion de Sab CD 15 o quedan aturdidas. Recupera 1d3 al amanecer."],
  ["tunica-estrellas", "Tunica de las estrellas", "mr", 1, 4, "+1 a las salvaciones; estrellas para lanzar proyectil magico; viaje al Plano Astral."],
  ["tunica-ojos", "Tunica de los ojos", "r", 1, 4, "Vision en la oscuridad y vision verdadera a 36 m; ventaja en Percepcion visual. Los conjuros de luz cercanos pueden cegarte."],
  ["tunica-objetos-utiles", "Tunica de objetos utiles", "i", 0, 4, "Parches que se convierten en objetos reales (puerta, bote, foso, perros...)."],
  ["tunica-archimago", "Tunica del archimago", "l", "un brujo, hechicero o mago", 4, "CA 15 + Des, ventaja contra conjuros, +2 a CD y ataques de conjuro."],
  ["ropas-remiendo", "Ropas de remiendo", "c", 0, 4, "Se remiendan solas del desgaste diario."],
  ["botas-aladas", "Botas aladas", "i", 1, 1, "4 cargas. Accion de magia: velocidad volando de 9 m durante 1 hora por carga. Recupera 1d4 al amanecer."],
  ["botas-elficas", "Botas elficas", "i", 0, 1, "Tus pasos no hacen ruido; ventaja en Destreza (Sigilo) para moverte en silencio."],
  ["botas-levitacion", "Botas de levitacion", "r", 1, 1, "Lanzas levitar sobre ti a voluntad."],
  ["botas-pista-falsa", "Botas de pista falsa", "c", 1, 1, "Tus huellas parecen las de otra criatura de tu tamano."],
  ["botas-tierras-invernales", "Botas de las tierras invernales", "i", 1, 1, "Resistencia al frio, ignoras el terreno dificil de hielo o nieve y aguantas -18 C o menos."],
  ["botas-velocidad", "Botas de velocidad", "r", 1, 1, "Accion adicional: duplicas tu velocidad y los ataques de oportunidad contra ti tienen desventaja. 10 minutos en total por descanso largo."],
  ["botas-zancadas-brincos", "Botas de zancadas y brincos", "i", 1, 1, "Tu velocidad es al menos 9 m y no baja por carga ni armadura pesada. Una vez por turno saltas hasta 9 m gastando 3 m de movimiento."],
  ["babuchas-trepar", "Babuchas de trepar cual aracnido", "i", 1, 0.5, "Te mueves por paredes y techos con las manos libres; velocidad trepando igual a tu velocidad."],
  ["brazales-arqueria", "Brazales de arqueria", "i", 1, 1, "Entrenamiento con arco largo y corto; +2 al dano con arcos."],
  ["brazales-defensa", "Brazales de defensa", "r", 1, 1, "+2 a la CA si no llevas armadura ni escudo."],
  ["guanteletes-fuerza-ogro", "Guanteletes de fuerza de ogro", "i", 1, 2, "Tu Fuerza es 19 (sin efecto si ya es mayor)."],
  ["guantes-atrapaflechas", "Guantes atrapaflechas", "i", 1, 0, "Reaccion: reduces el dano de un ataque a distancia en 1d10 + tu modificador de Destreza."],
  ["guantes-ladron", "Guantes de ladron", "i", 0, 0, "Imperceptibles mientras los llevas. +5 a las pruebas de Destreza (Juego de manos)."],
  ["guantes-natacion-escalada", "Guantes de natacion y escalada", "i", 1, 0, "Velocidad trepando y nadando igual a tu velocidad y +5 a Atletismo para trepar o nadar."],
  ["vendas-sin-armas-1", "Vendas de poder sin armas +1", "i", 0, 0, "+1 a ataque y dano con ataques sin armas, que hacen dano de fuerza."],
  ["vendas-sin-armas-2", "Vendas de poder sin armas +2", "r", 0, 0, "+2 a ataque y dano con ataques sin armas, que hacen dano de fuerza."],
  ["vendas-sin-armas-3", "Vendas de poder sin armas +3", "mr", 0, 0, "+3 a ataque y dano con ataques sin armas, que hacen dano de fuerza."],
  ["cinturon-fuerza-gigante-colinas", "Cinturon de fuerza de gigante de las colinas", "r", 1, 1, "Tu Fuerza es 21 (sin efecto si ya es mayor)."],
  ["cinturon-fuerza-gigante-piedra", "Cinturon de fuerza de gigante de piedra", "mr", 1, 1, "Tu Fuerza es 23 (sin efecto si ya es mayor)."],
  ["cinturon-fuerza-gigante-escarcha", "Cinturon de fuerza de gigante de escarcha", "mr", 1, 1, "Tu Fuerza es 23 (sin efecto si ya es mayor)."],
  ["cinturon-fuerza-gigante-fuego", "Cinturon de fuerza de gigante de fuego", "mr", 1, 1, "Tu Fuerza es 25 (sin efecto si ya es mayor)."],
  ["cinturon-fuerza-gigante-nubes", "Cinturon de fuerza de gigante de las nubes", "l", 1, 1, "Tu Fuerza es 27 (sin efecto si ya es mayor)."],
  ["cinturon-fuerza-gigante-tormenta", "Cinturon de fuerza de gigante de las tormentas", "l", 1, 1, "Tu Fuerza es 29 (sin efecto si ya es mayor)."],
  ["cinturon-enano", "Cinturon enano", "r", 1, 1, "+2 a Constitucion (max. 20), vision en la oscuridad, resistencia al veneno y ventaja en Carisma con enanos."],
  ["collar-adaptacion", "Collar de adaptacion", "i", 1, 0, "Respiras con normalidad en cualquier entorno y tienes ventaja en salvaciones contra el estado envenenado."],
  ["collar-bolas-fuego", "Collar de bolas de fuego", "r", 0, 1, "1d6 + 3 cuentas. Accion de magia: lanzas una como bola de fuego (CD 15); mas cuentas, mas dano."],
  ["collar-plegarias", "Collar de plegarias", "r", "un clerigo, druida o paladin", 1, "1d4 + 2 cuentas con conjuros: bendicion, curar heridas, restablecimiento mayor, castigo brillante y otros."],
  ["broche-escudo", "Broche escudo", "i", 1, 0, "Resistencia al dano de fuerza e inmunidad a proyectil magico."],
  ["diadema-estallidos", "Diadema de estallidos", "i", 0, 0, "Lanzas rayo abrasador (ataque +5) una vez al dia."],
  ["diadema-intelecto", "Diadema de intelecto", "i", 1, 0, "Tu Inteligencia es 19 (sin efecto si ya es mayor)."],
  ["sombrero-disfraz", "Sombrero de disfraz", "i", 1, 0, "Lanzas disfrazarse a voluntad."],
  ["sombrero-hechiceria", "Sombrero de hechiceria", "c", "un mago", 0, "Canalizador de mago. Accion de magia: intentas lanzar un truco de mago que no conoces, con una prueba de Int (Conocimiento arcano)."],
  ["sombrero-alimanas", "Sombrero de las alimanas", "c", 0, 0, "3 cargas: sacas un murcielago, una rana o una rata."],
  ["sombrero-multiples-conjuros", "Sombrero de multiples conjuros", "mr", "un mago", 0, "Canalizador de mago. Intentas un conjuro de mago que no conoces gastando el espacio: Int (Conocimiento arcano) CD 10 + nivel. Si fallas, efecto al azar."],
  ["yelmo-entender-idiomas", "Yelmo de entender idiomas", "i", 0, 3, "Lanzas entender idiomas a voluntad."],
  ["yelmo-fulgor", "Yelmo de fulgor", "mr", 1, 3, "Sus gemas lanzan luz del dia, bola de fuego, muro de fuego o rociada prismatica (CD 18). Cada gema se gasta al usarla."],
  ["yelmo-telepatia", "Yelmo de telepatia", "i", 1, 3, "Telepatia a 9 m; lanzas detectar pensamientos o sugestion (CD 13) una vez al dia cada uno."],
  ["yelmo-teletransporte", "Yelmo de teletransporte", "r", 1, 3, "3 cargas: teletransporte. Recupera 1d3 al amanecer."],
  ["yelmo-temible", "Yelmo temible", "c", 0, 3, "Tus ojos brillan en rojo y tu rostro queda en sombras."],
  ["gorro-respirar-agua", "Gorro de respirar bajo el agua", "i", 0, 0, "Crea una burbuja de aire alrededor de tu cabeza bajo el agua."],
  ["anteojos-encantamiento", "Anteojos de encantamiento", "i", 1, 0, "3 cargas: encantar persona (CD 13)."],
  ["ojo-bruja", "Ojo de bruja", "i", 0, 0, "3 cargas: ver invisibilidad o vision en la oscuridad sobre ti."],
  ["ojo-imitacion", "Ojo de imitacion", "c", 0, 0, "Sustituye a un ojo perdido y ve como uno normal."],
  ["protesis-extremidad", "Protesis de extremidad", "c", 0, 0, "Sustituye a una mano, brazo, pie o pierna perdidos y funciona igual."],

  // ── Contenedores, herramientas y otros objetos maravillosos ──
  ["bolsa-contencion", "Bolsa de contencion", "i", 0, 5, "Guarda hasta 250 kg y 2 m3. Pesa siempre 2,5 kg. Si se rompe, su contenido se pierde en el Plano Astral."],
  ["mochila-heward", "Morral practico de Heward", "r", 0, 5, "Bolsillo central de 250 kg y dos laterales de 100 kg. Lo que buscas siempre esta arriba. Pesa siempre 2,5 kg."],
  ["agujero-portatil", "Agujero portatil", "r", 0, 0, "Tela que, desplegada, abre un agujero extradimensional de 3 m de profundidad."],
  ["bolsa-devoradora", "Bolsa devoradora", "mr", 0, 15, "Parece una bolsa de contencion, pero es la boca de una criatura que devora lo que entra."],
  ["bolsa-judias", "Bolsa de judias", "r", 0, 0.5, "3d4 judias. Si caen, explotan (5d4 de fuerza, salvacion de Des CD 15). Plantadas, producen efectos al azar."],
  ["bolsa-trucos-gris", "Bolsa de trucos (gris)", "i", 0, 0.5, "Sacas una bola peluda que se convierte en un animal aliado. 3 veces al dia."],
  ["bolsa-trucos-rojiza", "Bolsa de trucos (oxidada)", "i", 0, 0.5, "Sacas una bola peluda que se convierte en un animal aliado. 3 veces al dia."],
  ["bolsa-trucos-marron", "Bolsa de trucos (marron)", "i", 0, 0.5, "Sacas una bola peluda que se convierte en un animal aliado. 3 veces al dia."],
  ["carcaj-ehlonna", "Carcaj de Ehlonna", "i", 0, 2, "Guarda hasta 60 flechas, 18 jabalinas y 6 objetos largos; siempre pesa 2 lb."],
  ["saquito-especias", "Saquito de especias", "c", 0, 0, "10 cargas: sacas una pizca de cualquier condimento no magico."],
  ["vasija-alquimica", "Vasija alquimica", "i", 0, 12, "Accion de magia: produce un liquido a elegir (acido, aceite, agua, cerveza, miel, vino, veneno...)."],
  ["decantador-agua-interminable", "Decantador de agua interminable", "i", 0, 2, "Produce agua: chorro, fuente o geiser."],
  ["jarra-sobriedad", "Jarra de sobriedad", "c", 0, 1, "Nada de lo que bebes en ella te emborracha."],
  ["alfombra-voladora", "Alfombra voladora", "mr", 0, 0, "Accion de magia con la palabra de mando: levita y vuela; la velocidad depende de su tamano y carga."],
  ["escoba-voladora", "Escoba voladora", "i", 0, 3, "Vuela a 15 m con hasta 90 kg; acude a tu llamada desde 1,5 km."],
  ["escoba-danzante-baba-yaga", "Escoba danzante de Baba Yaga", "i", 1, 3, "Accion de magia: se convierte en una escoba animada que obedece tus ordenes mentales a 9 m."],
  ["bote-plegable", "Bote plegable", "r", 0, 4, "Caja de madera que se convierte en un bote o en un barco."],
  ["fortaleza-instantanea-daern", "Fortaleza instantanea de Daern", "r", 1, 0, "Cubo que se convierte en una torre de adamantina."],
  ["portal-cubico", "Portal cubico", "l", 0, 0, "3 cargas: cada cara lleva a un plano distinto; lanzas desplazamiento entre planos o portal. Recupera 1d3 al amanecer."],
  ["pozo-muchos-mundos", "Pozo de los muchos mundos", "l", 0, 0, "Tela que abre un portal a otro mundo o plano."],
  ["aparato-kwalish", "Aparato de Kwalish", "l", 0, 500, "Barril de hierro que se convierte en un sumergible con pinzas."],
  ["bandas-hierro-bilarro", "Bandas de hierro de Bilarro", "r", 0, 1, "Accion de magia: ataque a distancia contra una criatura Enorme o menor a 18 m; si aciertas, queda apresada."],
  ["grilletes-dimensionales", "Grilletes dimensionales", "r", 0, 6, "Se ponen a una criatura incapacitada, de Pequena a Grande. No puede teletransportarse ni viajar a otros planos."],
  ["cuerda-escalada", "Cuerda de escalada", "i", 0, 3, "Cuerda de 18 m que se mueve, se ata y se desata a tu orden."],
  ["cuerda-enredadora", "Cuerda enredadora", "r", 0, 3, "9 m. Accion de magia: enreda a una criatura a 6 m (salvacion de Des CD 15 o apresada)."],
  ["cuerda-reparadora", "Cuerda reparadora", "c", 0, 3, "15 m. Accion de magia: une los trozos cortados que se toquen."],
  ["cerradura-enganosa", "Cerradura enganosa", "c", 0, 1, "Incluye una llave. Las pruebas de Destreza para forzarla tienen desventaja."],
  ["llave-misteriosa", "Llave misteriosa", "c", 0, 0, "Tiene una pequena probabilidad de abrir cualquier cerradura; luego desaparece."],
  ["carillon-apertura", "Carillon de apertura", "r", 0, 0, "10 usos: abre una cerradura o un cierre a 36 m."],
  ["linterna-revelacion", "Linterna de revelacion", "i", 0, 2, "Luz brillante a 9 m y tenue otros 9 m. Las criaturas y objetos invisibles se ven dentro de su luz brillante. Gasta aceite."],
  ["vela-invocacion", "Vela de invocacion", "mr", 1, 0, "Arde 4 horas. Dentro de su luz tienes ventaja en las pruebas con d20 y un clerigo o druida lanza conjuros de nivel 1 sin gastar espacios."],
  ["vela-profundidad", "Vela de la profundidad", "c", 0, 0, "No se apaga bajo el agua."],
  ["botella-ifrit", "Botella de ifrit", "mr", 0, 1, "Al abrirla sale un ifrit: puede atacarte, servirte 1 hora o conceder deseos."],
  ["botella-siemprehumeante", "Botella siemprehumeante", "i", 0, 1, "Al abrirla emite una nube de humo espeso cada vez mayor."],
  ["frasco-hierro", "Frasco de hierro", "l", 0, 1, "Atrapa a una criatura de otro plano y puede liberarla para que te sirva."],
  ["brasero-elementales-fuego", "Brasero para controlar elementales de fuego", "r", 0, 5, "Invoca a un elemental de fuego que te obedece."],
  ["cuenco-elementales-agua", "Cuenco para controlar elementales de agua", "r", 0, 3, "Invoca a un elemental de agua que te obedece."],
  ["incensario-elementales-aire", "Incensario para controlar elementales de aire", "r", 0, 1, "Invoca a un elemental de aire que te obedece."],
  ["piedra-elementales-tierra", "Piedra de controlar elementales de tierra", "r", 0, 5, "Invoca a un elemental de tierra que te obedece."],
  ["gema-elemental", "Gema elemental", "i", 0, 0, "Al romperla invoca a un elemental del tipo de la gema."],
  ["gem-resplandor", "Gema del resplandor", "i", 0, 0, "50 cargas: luz, rayo cegador o destello cegador."],
  ["gema-vision", "Gema de vision", "r", 1, 0, "3 cargas: vision verdadera durante 10 minutos."],
  ["bola-cristal", "Bola de cristal", "mr", 1, 7, "Escudrinamiento (CD 17)."],
  ["bola-cristal-leer-mentes", "Bola de cristal de leer mentes", "l", 1, 7, "Escudrinamiento y detectar pensamientos sobre lo que ves."],
  ["bola-cristal-telepatia", "Bola de cristal de telepatia", "l", 1, 7, "Escudrinar (CD 17), telepatia con quien veas cerca del sensor y sugestion (CD 17) una vez por amanecer."],
  ["bola-cristal-vision-veraz", "Bola de cristal de vision veraz", "l", 1, 7, "Escudrinamiento con vision verdadera."],
  ["orbe-direccion", "Orbe de la direccion", "c", 0, 1, "Canalizador arcano; te indica el norte."],
  ["orbe-tiempo", "Orbe del tiempo", "c", 0, 1, "Canalizador arcano; te dice el momento del dia."],
  ["canica-fuerza", "Canica de fuerza", "r", 0, 0, "Accion de magia: explota a 18 m en 3 m de radio (salvacion de Des CD 15 o 5d4 de fuerza) y encierra a quienes fallan en una esfera de fuerza 1 minuto."],
  ["cubo-fuerza", "Cubo de fuerza", "r", 1, 1, "10 cargas: cada cara lanza un conjuro de proteccion (CD 17). Recupera 1d6 al amanecer."],
  ["cubo-invocacion", "Cubo de invocacion", "r", 0, 1, "Accion de magia: giras la manivela y lanza al azar un conjuro de invocacion de nivel 5, sin concentracion."],
  ["esfera-aniquilacion", "Esfera de aniquilacion", "l", 0, 0, "Esfera de negrura que destruye todo lo que toca."],
  ["espejo-atrapavidas", "Espejo atrapavidas", "mr", 0, 50, "Atrapa en su interior a las criaturas que se reflejan en el."],
  ["estatuilla-poder-maravilloso", "Estatuilla de poder maravilloso", "v", 0, 1, "Figura que se convierte en una criatura real (cuervo de plata, grifo de bronce, cabras de marfil, etc.)."],
  ["ficha-pluma-quaal-dmg", "Ficha de pluma de Quaal", "v", 0, 0, "Un uso: ancla, ave, abanico, bote cisne, arbol o latigo."],
  ["cuerno-alarma-silenciosa", "Cuerno de alarma silenciosa", "c", 0, 2, "4 cargas. Accion de magia: solo lo oye la criatura que elijas, hasta 180 m. Recupera 1d4 al amanecer."],
  ["cuerno-estallido", "Cuerno de estallido", "r", 0, 2, "Accion de magia: cono de 9 m, 5d8 de trueno y ensordecido 1 minuto (salvacion de Con CD 15). Cada uso tiene un 20 % de explotar."],
  ["cuerno-valhalla", "Cuerno del Valhalla", "v", 0, 2, "Accion de magia: invoca espiritus guerreros de Ysgard. Plata o laton: rara; bronce: muy rara; hierro: legendaria."],
  ["instrumento-bardos", "Instrumento de los bardos", "v", "un bardo", 3, "Instrumento que lanza conjuros extra de bardo."],
  ["instrumento-transcripcion", "Instrumento de transcripcion", "c", 0, 1, "Escribe la musica que tocas."],
  ["abanico-viento", "Abanico del viento", "i", 0, 0, "Lanzas rafaga de viento (CD 13). Cada uso repetido antes del amanecer suma un 20 % de que falle y se rompa."],
  ["tablero-espiritus", "Tablero de espiritismo", "mr", 0, 2, "Tablero con letras que permite comunicarse con espiritus."],
  ["baraja-ilusiones", "Baraja de ilusiones", "i", 0, 0, "Cartas que crean ilusiones de criaturas."],
  ["baraja-multiples-cosas", "Baraja de multiples cosas", "l", 0, 0, "Cartas con efectos poderosos, buenos y terribles."],
  ["caldero-renacimiento", "Caldero de renacimiento", "mr", "un druida o brujo", 10, "Canalizador y componente para escudrinar. Puede crecer y ayuda a alzar a los muertos."],
  ["dado-embustero", "Dado del embustero", "c", 1, 0, "Dado de seis caras: controlas el numero que sale."],
  ["disolvente-universal", "Disolvente universal", "l", 0, 0, "Disuelve cualquier adhesivo, incluido el pegamento soberano."],
  ["pegamento-soberano", "Pegamento soberano", "l", 0, 0, "Une dos objetos de forma permanente."],
  ["globo-flotante", "Globo flotante", "i", 0, 1, "Esfera de cristal que emite luz, o luz del dia una vez por amanecer. Accion de magia: flota y te sigue a 18 m o menos."],
  ["libro-conjuros-imperecedero", "Libro de conjuros imperecedero", "c", 0, 3, "No sufre dano por fuego ni agua y no se deteriora."],
  ["maceta-despertar", "Maceta del despertar", "c", 0, 2, "Un arbusto plantado 30 dias se vuelve un arbusto despertado amistoso y la maceta se rompe."],
  ["manual-golems", "Manual de golems", "mr", 0, 5, "Contiene las instrucciones para crear un golem."],
  ["manual-salud", "Manual de la salud corporal", "mr", 0, 5, "Estudiarlo 48 horas en 6 dias: Constitucion +2 (max. 30). Luego pierde la magia durante un siglo."],
  ["manual-agilidad", "Manual de rapidez de accion", "mr", 0, 5, "Estudiarlo 48 horas en 6 dias: Destreza +2 (max. 30). Luego pierde la magia durante un siglo."],
  ["manual-ejercicios-corporales", "Manual del ejercicio beneficioso", "mr", 0, 5, "Estudiarlo 48 horas en 6 dias: Fuerza +2 (max. 30). Luego pierde la magia durante un siglo."],
  ["tomo-claridad-intelectual", "Tomo de pensamiento claro", "mr", 0, 5, "Estudiarlo 48 horas en 6 dias: Inteligencia +2 (max. 30). Luego pierde la magia durante un siglo."],
  ["tomo-comprension", "Tomo de entendimiento (comprension)", "mr", 0, 5, "Estudiarlo 48 horas en 6 dias: Sabiduria +2 (max. 30). Luego pierde la magia durante un siglo."],
  ["tomo-liderazgo-influencia", "Tomo de liderazgo e influencia", "mr", 0, 5, "Estudiarlo 48 horas en 6 dias: Carisma +2 (max. 30). Luego pierde la magia durante un siglo."],
  ["tomo-lengua-detenida", "Tomo de la lengua detenida", "l", "un mago", 5, "Libro de conjuros con una lengua en la cubierta que susurra secretos."],
  ["pigmentos-nolzur", "Maravillosos pigmentos de Nolzur", "mr", 0, 1, "Pinturas que convierten lo pintado en objetos reales."],
  ["moneda-rivalidad", "Moneda de rivalidad", "c", 0, 0, "1 carga por amanecer. Accion de magia: la lanzas y sale cara o cruz, con las figuras de dos rivales famosos."],
  ["muneca-parlante", "Muneca parlante", "c", 1, 1, "Le ensenas hasta seis frases y las dice cuando se cumple una condicion."],
  ["perla-poder", "Perla de poder", "i", "un lanzador de conjuros", 0, "Accion de magia: recuperas un espacio de conjuro de nivel 3 o menos. Una vez por amanecer."],
  ["pertiga-contraible", "Pertiga contraible", "c", 0, 7, "Se encoge a una vara de 30 cm o vuelve a ser pertiga."],
  ["pertiga-pescar", "Pertiga de pescar", "c", 0, 7, "Se convierte en una cana de pescar y vuelve a ser pertiga."],
  ["piedra-buena-fortuna", "Piedra de la buena fortuna", "i", 1, 0, "+1 a las pruebas de caracteristica y a las tiradas de salvacion."],
  ["piedra-ioun", "Piedra Ioun", "v", 1, 0, "Orbita tu cabeza y da un beneficio segun su tipo (por ejemplo, +1 a la CA o a una caracteristica)."],
  ["piedras-mensajeras", "Piedras mensajeras", "i", 0, 0, "Par de piedras: lanzas recado al portador de la otra, una vez por amanecer."],
  ["pipa-monstruos-humo", "Pipa de monstruos de humo", "c", 0, 0, "Exhalas humo con forma de criatura."],
  ["rubi-mago-guerra", "Rubi del mago de guerra", "c", "un lanzador de conjuros", 0, "Te permite usar un arma sencilla o marcial como canalizador de conjuros."],
  ["silla-monta-caballero", "Silla de monta del caballero", "i", 0, 25, "No pueden desmontarte contra tu voluntad y los ataques contra la montura tienen desventaja."],
  ["trompetilla-escucha", "Trompetilla de escucha", "c", 0, 1, "Pegada al oido, suprime el estado ensordecido."],

  // ── Agregados tras comparar con el indice del libro ──
  ["capa-ondulante", "Capa ondulante", "c", 0, 1, "Accion adicional: ondea de forma teatral durante 1 minuto."],
  ["anteojos-noche", "Anteojos de la noche (gafas de noche)", "i", 0, 0, "Vision en la oscuridad a 18 m; si ya la tienes, su alcance aumenta 18 m."],
  ["anteojos-vision-minuciosa", "Anteojos de vision minuciosa", "i", 0, 0, "Hasta 30 cm: vision en la oscuridad y ventaja en Inteligencia (Investigacion) para examinar algo."],
  ["anteojos-vista-aguila", "Anteojos de vista de aguila", "i", 0, 0, "Ventaja en Sabiduria (Percepcion) que dependa de la vista; ves detalles muy lejanos con buena visibilidad."],
  ["armadura-cuero-tachonado-encantado", "Cuero tachonado encantado", "r", 0, 13, "+1 a la CA. Accion adicional: toma el aspecto de ropa normal o de otra armadura."],
  ["lengua-fuego", "Lengua de fuego", "r", 1, 3, "Cualquier arma cuerpo a cuerpo. Accion adicional: se cubre de llamas, da luz y hace 2d6 de dano de fuego adicional."],
  ["hacha-verdugo", "Hacha de verdugo", "mr", 0, 7, "+1 a ataque y dano. Contra humanoides, 2d6 de dano cortante adicional y ganas esos PG temporales."],
  ["laud-acometida-atronadora", "Laud de acometida atronadora", "mr", 0, 2, "Se empuna como garrote: 2d6 de dano de trueno adicional. Un bardo puede atacar con Carisma si canta o tararea."],
  ["flauta-aparicion", "Flauta de la aparicion", "i", 0, 1, "3 cargas. Accion de magia: las criaturas que elijas a 9 m hacen salvacion de Sab CD 15 o quedan asustadas 1 minuto. Recupera 1d3 al amanecer."],
  ["flauta-cloacas", "Flauta de las cloacas", "i", 1, 1, "Las ratas te ignoran. 3 cargas: convocas un enjambre de ratas por carga. Recupera 1d3 al amanecer."],
  ["instrumento-ilusiones", "Instrumento de ilusiones", "c", 0, 1, "Al tocarlo, creas ilusiones visuales inofensivas a 1,5 m (4,5 m si eres bardo)."],
  ["herraduras-velocidad", "Herraduras de velocidad", "r", 0, 4, "Juego de cuatro. La velocidad de la montura aumenta 9 m."],
  ["herraduras-cefiro", "Herraduras del cefiro", "mr", 0, 4, "Juego de cuatro. La montura flota a 10 cm del suelo: cruza agua o lava, no deja huellas e ignora el terreno dificil."],
  ["pocion-filtro-amor", "Filtro de amor", "i", 0, 0.5, "Quedas hechizado 1 hora por la proxima criatura que veas en los 10 minutos siguientes a beberlo."],
  ["mano-vecna", "Mano de Vecna", "a", 1, 0, "Artefacto del liche Vecna. Tu Fuerza es 20; 8 cargas de conjuros (CD 18). Corrompe a quien se la injerta."],

  // ── Artefactos ──
  ["negrarma", "Negrarma", "a", 1, 6, "Espadon del Penacho Blanco. +3 a ataque y dano. Devora almas; cuidado al golpear muertos vivientes."],
  ["oleaje", "Oleaje", "a", 1, 4, "Tridente del Penacho Blanco. +3 a ataque y dano. Con un 20, 21 de dano necrotico adicional. Respiras bajo el agua."],
  ["rotundo", "Rotundo", "a", "un enano o quien tenga sintonia con un cinturon enano", 5, "Martillo de guerra del Penacho Blanco. +3 a ataque y dano. Arrojadizo (18/54 m): 1d8 de fuerza adicional, mas contra algunos enemigos."],
  ["hacha-senores-enanos", "Hacha de los senores enanos", "a", 1, 4, "Artefacto ancestral de los enanos."],
  ["espada-kas", "Espada de Kas", "a", 1, 3, "Espada larga del traidor Kas. +3 a ataque y dano, critico con 19 o 20 y 2d10 cortante adicional contra muertos vivientes."],
  ["ojo-vecna", "Ojo de Vecna", "a", 1, 0, "Artefacto del liche Vecna."],
  ["orbe-dragones", "Orbe de los dragones", "a", 1, 5, "Artefacto que domina a los dragones."],
  ["varita-orcus", "Varita de Orcus", "a", 1, 2, "Artefacto del senor demoniaco Orcus."],
  ["libro-oscuridad-vil", "Libro de la oscuridad vil", "a", 1, 5, "Artefacto de magia malvada."],
  ["libro-obras-elevadas", "Libro de las obras elevadas", "a", 1, 5, "Artefacto sagrado del bien."],
];
const MAGIC_ITEMS_2024 = MAGIC_2024.map(([id, name, rarity, attune, lb, rule, price]) => {
  const [label, basePrice] = MAGIC_RARITY_2024[rarity];
  const consumable = MAGIC_CONSUMABLE_2024.test(id);
  const attuneText = attune ? ` (requiere sintonizacion${attune === 1 ? "" : ` por parte de ${attune}`})` : "";
  const value = price ?? (consumable ? basePrice / 2 : basePrice);
  return [id, name, consumable ? "Consumible" : "Equipo", lb, value, `${label}${attuneText}. ${rule}`, DMG_2024];
});

const ITEM_DATABASE_2024 = [
  // ══════════════════════════════════════════════════════════════════
  // LA CIUDADELA SOMBRIA — Tesoros oficiales (Cuentos del Portal Bostezante)
  // ══════════════════════════════════════════════════════════════════
  ['bolsa-goblin-z3', 'Bolsa de monedas (goblin)', 'Tesoro', 0.2, 4, 'Contiene 23 PP y 4 PO. Zona 3, cadaver de goblin en el pozo.', 'Ciudadela Sombria'],
  ['flecha-magica', 'Flecha +1', 'Equipo', 0.05, 25, '+1 a impactar y al dano. Hallada en aljaba de esqueleto. Zona 5.', 'Ciudadela Sombria'],
  ['zafiro-pequeno', 'Zafiro pequeno (10 PO)', 'Tesoro', 0.05, 10, 'Piedra preciosa azul intenso. Habia cinco en el barril de mephits. Zona 14.', 'Ciudadela Sombria'],
  ['ficha-pluma-quaal', 'Ficha de pluma de Quaal (arbol)', 'Tesoro', 0.1, 75, 'Objeto magico: invoca un arbol grande. Pertenecia a Yusdrayl. Zona 21.', 'Ciudadela Sombria'],
  ['pergamino-abrir', 'Pergamino de abrir', 'Consumible', 0.1, 50, 'Nivel 2 arcano: abre cerraduras o desbloquea objetos cerrados magicamente. Zona 21. Lo puede leer quien tenga Abrir en la lista de conjuros de su clase (bardo, hechicero, mago). CD 13, ataque +5.', 'Ciudadela Sombria'],
  ['pergamino-armadura-mago', 'Pergamino de armadura de mago', 'Consumible', 0.1, 50, 'Nivel 1 arcano: CA 13 + Destreza para el objetivo durante 8 horas. Zona 21. Lo puede leer quien tenga el conjuro en la lista de su clase (hechicero, mago).', 'Ciudadela Sombria'],
  ['pergamino-trepar', 'Pergamino de trepar cual aracnido', 'Consumible', 0.1, 50, 'Nivel 2 arcano: el objetivo puede escalar paredes y techos durante 1 hora. Zona 21. Lo puede leer quien tenga el conjuro en la lista de su clase (brujo, hechicero, mago).', 'Ciudadela Sombria'],
  ['elixir-salud', 'Elixir de salud (3 dosis)', 'Consumible', 0.5, 120, 'Cada dosis elimina: ceguera, sordera, paralisis o veneno. Zona 21.', 'Ciudadela Sombria'],
  ['figurita-jade-pequena', 'Figurita de jade de dragon (15 PO)', 'Tesoro', 0.2, 15, 'Figura menuda de jade con forma de dragon. Cuatro sobre el altar + una quinta en el pozo. Zona 15.', 'Ciudadela Sombria'],
  ['figurita-jade-grande', 'Figurita de jade de dragon (20 PO)', 'Tesoro', 0.5, 20, 'Figurita de jade mayor, en el nido de Calcryx. Zona 37.', 'Ciudadela Sombria'],
  ['caliz-cristal', 'Caliz de cristal (5 PO)', 'Tesoro', 0.3, 5, 'Caliz fino de cristal del nido de Calcryx. Zona 37.', 'Ciudadela Sombria'],
  ['vajilla-plata', 'Pieza de vajilla de plata elegante (1 PO)', 'Tesoro', 0.2, 1, 'Una pieza de la vajilla fina de plata del nido de Calcryx. Habia 24 en total. Zona 37.', 'Ciudadela Sombria'],
  ['estuche-khundrukar', 'Estuche de pergamino de Khundrukar', 'Tesoro', 0.2, 100, 'Estuche de hueso con inscripcion "Khundrukar" en runas enanas. Vale 100 PO en comunidades enanas. Zona 37.', 'Ciudadela Sombria'],
  ['anillo-oro-zafiro', 'Anillo de oro con zafiro (25 PO)', 'Tesoro', 0.1, 25, 'Anillo de oro con zafiro incrustado. Perdido en el pozo de los bandidos goblins. Zona 35.', 'Ciudadela Sombria'],
  ['jarra-plata-enana', 'Jarra de plata de manufactura enana (50 PO)', 'Tesoro', 1, 50, 'Jarra de plata con trabajo fino enano. Contiene vino goblin asqueroso. Zona 33.', 'Ciudadela Sombria'],
  ['anillo-karakas', 'Anillo de oro de Karakas (10 PO)', 'Tesoro', 0.1, 10, 'Anillo de oro con nombre de Karakas grabado en el dedo del explorador muerto. Zona 30.', 'Ciudadela Sombria'],
  ['piedra-preciosa-25', 'Piedra preciosa (25 PO)', 'Tesoro', 0.05, 25, 'Gema hallada entre los restos de los exploradores. Habia tres (25 PO cada una). Zona 30.', 'Ciudadela Sombria'],
  ['pergamino-fuego-faerico', 'Pergamino de fuego faerico', 'Consumible', 0.1, 50, 'Nivel 1: rodea de luz faerica a criaturas u objetos. Da ventaja en ataques contra ellos. Concentracion, 1 minuto. Salvacion de Des CD 13. Zona 41. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, druida).', 'Ciudadela Sombria'],
  ['pergamino-retirada', 'Pergamino de retirada expeditiva', 'Consumible', 0.1, 50, 'Nivel 1 arcano: puedes correr como accion adicional durante 10 minutos (concentracion). Zona 41. Lo puede leer quien tenga el conjuro en la lista de su clase (brujo, hechicero, mago).', 'Ciudadela Sombria'],
  ['estatua-agata-corellon', 'Estatua de agata de Corellon Larethian (30 PO)', 'Tesoro', 0.5, 30, 'Estatua delicada de agata que representa a la deidad elfa Corellon Larethian. Zona 40.', 'Ciudadela Sombria'],
  ['daga-ceremonial', 'Daga ceremonial (125 PO)', 'Equipo', 1, 125, 'Daga de elaboracion exquisita con decoracion ceremonial. Del sacerdote dragon.', 'Ciudadela Sombria'],
  ['anillo-plata-sacerdote', 'Anillo de plata (15 PO)', 'Tesoro', 0.1, 15, 'Anillo de plata ornamentado. Habia dos en el sarcofago del sacerdote dragon.', 'Ciudadela Sombria'],
  ['amuleto-plata-sacerdote', 'Amuleto de plata (15 PO)', 'Tesoro', 0.2, 15, 'Amuleto de plata con motivos draconicos. Hallado en el sarcofago del sacerdote dragon.', 'Ciudadela Sombria'],
  ['pergamino-orden-imperiosa', 'Pergamino de orden imperiosa', 'Consumible', 0.1, 50, 'Nivel 1 divino: criatura objetivo obedece una orden de una sola palabra si falla una salvacion de Sab CD 13. Del sarcofago del sacerdote dragon. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, clerigo, paladin).', 'Ciudadela Sombria'],
  ['pergamino-curar-n2', 'Pergamino de curar heridas (nv 2)', 'Consumible', 0.1, 150, 'Lanzado a nivel 2 (reglas 2024): restaura 4d8 + tu modificador por caracteristica de lanzamiento. Del sarcofago del sacerdote dragon. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, clerigo, druida, explorador, paladin).', 'Ciudadela Sombria'],
  ['pergamino-infligir-n2', 'Pergamino de infligir heridas (nv 2)', 'Consumible', 0.1, 150, 'Lanzado a nivel 2 (reglas 2024): una criatura que toques hace una salvacion de Con CD 13; sufre 3d10 de dano necrotico, o la mitad si la supera. Del sarcofago del sacerdote dragon. Lo puede leer quien tenga el conjuro en la lista de su clase (clerigo).', 'Ciudadela Sombria'],
  ['pergamino-saeta-n2', 'Pergamino de saeta guia (nv 2)', 'Consumible', 0.1, 150, 'Lanzado a nivel 2 (reglas 2024): ataque de conjuro +5; 5d6 de dano radiante y la siguiente tirada de ataque contra el objetivo tiene ventaja. Del sarcofago. Lo puede leer quien tenga el conjuro en la lista de su clase (clerigo).', 'Ciudadela Sombria'],
  ['pocion-resistencia-fuego', 'Pocion de resistencia (fuego)', 'Consumible', 0.5, 150, 'Resistencia al dano de fuego durante 1 hora. Hallada en la sala de la vela.', 'Ciudadela Sombria'],
  ['silbato-llamador-nocturno', 'Silbato Llamador Nocturno', 'Equipo', 0.1, 400, 'Infrecuente. De cristal, con forma de dragon enroscado y su nombre en runas enanas. Sonado en la oscuridad o bajo el cielo nocturno, lanza animar a los muertos; tras animar a una criatura no puede repetirse hasta pasados 7 dias. Zona 27.', 'Ciudadela Sombria'],
  ['varita-enmaranar', 'Varita de enmaranar', 'Equipo', 1, 400, 'Infrecuente (requiere sintonizacion por parte de un lanzador de conjuros). 7 cargas: gasta 1 o mas para lanzar enmaranar (CD 13). Recupera 1d6 + 1 al amanecer. Si gastas la ultima, tira 1d20: con un 1 se vuelve cenizas. Zona 56.', 'Ciudadela Sombria'],
  ['anillo-sellar-hucrele', 'Anillo de sellar Hucrele (20 PO)', 'Tesoro', 0.1, 20, 'Anillo de oro con sello Hucrele. Lo llevaba Sharwyn. Recompensa 125 PO si se devuelve a Kerowyn.', 'Ciudadela Sombria'],
  ['fruta-curativa', 'Fruta curativa de la Ciudadela', 'Consumible', 0.2, 50, 'Fruta magica del Arbol de Gulthias. Se vende en Oakhurst por unas 50 PO.', 'Ciudadela Sombria'],
  ['antorcha-verde', 'Antorcha de llama permanente (verde)', 'Equipo', 1, 0, 'Antorcha con conjuro de llama permanente de color verde. Objeto magico unico.', 'Ciudadela Sombria'],
  ['despedazadora', 'Despedazadora', 'Equipo', 3, 400, 'Infrecuente (requiere sintonizacion). Espada larga: 1d8 cortante, versatil (1d10). +1 a ataque y dano. Si impacta un objeto, es critico automatico y puede hacer dano contundente o cortante. El dano no magico no la afecta. Zona 56.', 'Ciudadela Sombria'],
  ['armadura-bandas-hucrele', 'Armadura de bandas con blason Hucrele', 'Equipo', 60, 200, 'Armadura pesada. CA 17. Fuerza 15. Desventaja en Sigilo. Lleva el blason de la familia Hucrele. Zona 41.', 'Ciudadela Sombria'],
  ['vela-llama-permanente', 'Vela de llama permanente', 'Utilidad', 0.1, 0, 'Vela con llama permanente: da luz, no calienta y no se consume. Zona 27.', 'Ciudadela Sombria'],
  ['pergamino-rayo-abrasador', 'Pergamino de rayo abrasador', 'Consumible', 0.1, 200, 'Nivel 2: tres rayos, ataque de conjuro +5 cada uno, 2d6 de fuego por rayo. Zona 51. Lo puede leer quien tenga el conjuro en la lista de su clase (hechicero, mago).', 'Ciudadela Sombria'],
  ['pergamino-flecha-acida', 'Pergamino de flecha acida de Melf', 'Consumible', 0.1, 200, 'Nivel 2: ataque de conjuro +5; 4d4 de acido y 2d4 mas al final del siguiente turno del objetivo. Si falla, la mitad del dano inicial. Zona 51. Lo puede leer quien tenga el conjuro en la lista de su clase (mago).', 'Ciudadela Sombria'],
  ['pergamino-enmaranar', 'Pergamino de enmaranar', 'Consumible', 0.1, 50, 'Nivel 1: plantas en un cuadrado de 6 m; salvacion de Fue CD 13 o apresado. Concentracion, 1 minuto. Zona 53. Lo puede leer quien tenga el conjuro en la lista de su clase (druida, explorador).', 'Ciudadela Sombria'],
  ['pergamino-proteccion-veneno', 'Pergamino de proteccion contra veneno', 'Consumible', 0.1, 200, 'Nivel 2: quita el estado envenenado; durante 1 hora, ventaja en salvaciones contra veneno y resistencia al dano de veneno. Zona 53. Lo puede leer quien tenga el conjuro en la lista de su clase (clerigo, druida, explorador, paladin).', 'Ciudadela Sombria'],
  ['anillo-sellar-talgen', 'Anillo de sellar de Talgen (20 PO)', 'Tesoro', 0.1, 20, 'Anillo de oro con el sello Hucrele que pertenecia a Talgen. Recompensa si se devuelve a Kerowyn. Zona 41.', 'Ciudadela Sombria'],
  ['peridoto-dragon', 'Peridoto tallado como dragon (10 PO)', 'Tesoro', 0.05, 10, 'Gema verde tallada con forma de dragon. Habia seis. Zona 27.', 'Ciudadela Sombria'],
  ['gema-5po', 'Gema pequena (5 PO)', 'Tesoro', 0.02, 5, 'Gema de poco valor hallada en una ratonera. Zona 28.', 'Ciudadela Sombria'],
  ['onice-30po', 'Onice (30 PO)', 'Tesoro', 0.05, 30, 'Piedra negra del cofre de hierro. Habia dos. Zona 41.', 'Ciudadela Sombria'],
  ['pendientes-plata', 'Pendientes de plata con piedras lunares (20 PO)', 'Tesoro', 0.05, 20, 'Los llevaba un hobgoblin. Habia dos, 20 PO cada uno. Zona 41.', 'Ciudadela Sombria'],
  ['collar-hobgoblin', 'Collar con piedras lunares (50 PO)', 'Tesoro', 0.1, 50, 'A juego con los pendientes. Lo llevaba un hobgoblin. Zona 41.', 'Ciudadela Sombria'],
  ['zafiro-50po', 'Zafiro (50 PO)', 'Tesoro', 0.05, 50, 'Piedra preciosa azul hallada en un nido. Habia dos en cada uno. Zonas 45 y 49.', 'Ciudadela Sombria'],
  ['agata-20po', 'Agata (20 PO)', 'Tesoro', 0.05, 20, 'Piedra del escritorio del estudio. Habia cuatro. Zona 53.', 'Ciudadela Sombria'],
  ['tomo-draconico', 'Tomo de conocimiento draconico (150 PO)', 'Tesoro', 5, 150, 'Libro antiguo sobre dragones. Zona 51.', 'Ciudadela Sombria'],
  ['libro-teorias-druidicas', 'Libro de teorias druidicas (150 PO)', 'Tesoro', 5, 150, 'Libro sobre teorias druidicas del estudio. Zona 53.', 'Ciudadela Sombria'],
  // Pergaminos de las tablas de los PNJ de Oakhurst
  ['pergamino-bendicion', 'Pergamino de bendicion', 'Consumible', 0.1, 50, 'Nivel 1: hasta tres criaturas suman 1d4 a ataques y salvaciones. Concentracion, 1 minuto. Posible premio de Kerowyn. Lo puede leer quien tenga el conjuro en la lista de su clase (clerigo, paladin).', 'Ciudadela Sombria'],
  ['pergamino-escudo-fe', 'Pergamino de escudo de la fe', 'Consumible', 0.1, 50, 'Nivel 1: +2 a la CA de una criatura. Concentracion, 10 minutos. Posible premio de Kerowyn. Lo puede leer quien tenga el conjuro en la lista de su clase (clerigo, paladin).', 'Ciudadela Sombria'],
  ['pergamino-heroismo', 'Pergamino de heroismo', 'Consumible', 0.1, 50, 'Nivel 1: inmune a estar asustado y PG temporales al inicio de cada turno. Concentracion, 1 minuto. Posible premio de Kerowyn. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, paladin).', 'Ciudadela Sombria'],
  ['pergamino-curar-heridas', 'Pergamino de curar heridas', 'Consumible', 0.1, 50, 'Nivel 1: 2d8 + tu modificador de lanzamiento. Posible premio de Vurnor. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, clerigo, druida, explorador, paladin).', 'Ciudadela Sombria'],
  ['pergamino-luz', 'Pergamino de luz', 'Consumible', 0.1, 30, 'Truco: un objeto da luz brillante a 6 m y tenue otros 6 m durante 1 hora. Posible premio de Garon. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, clerigo, hechicero, mago).', 'Ciudadela Sombria'],
  ['pergamino-amistad', 'Pergamino de amistad', 'Consumible', 0.1, 30, 'Truco: una criatura hace salvacion de Sab CD 13 o queda hechizada. Concentracion, 1 minuto. Posible premio de Garon. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, brujo, hechicero, mago).', 'Ciudadela Sombria'],
  ['pergamino-hechizar-persona', 'Pergamino de hechizar persona', 'Consumible', 0.1, 50, 'Nivel 1: un humanoide hace salvacion de Sab CD 13 o queda hechizado 1 hora. Posible premio de Garon. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, brujo, druida, hechicero, mago).', 'Ciudadela Sombria'],
  ['pergamino-entender-idiomas', 'Pergamino de entender idiomas (comprender idiomas)', 'Consumible', 0.1, 50, 'Nivel 1: entiendes cualquier idioma hablado o escrito que toques durante 1 hora. Posible premio de Garon. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, brujo, hechicero, mago).', 'Ciudadela Sombria'],
  ['pergamino-palabra-curacion', 'Pergamino de palabra de curacion', 'Consumible', 0.1, 50, 'Nivel 1: accion adicional: 2d4 + tu modificador de lanzamiento a 18 m. Posible premio de Corkie. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, clerigo, druida).', 'Ciudadela Sombria'],
  ['pergamino-purificar-comida', 'Pergamino de purificar comida y bebida', 'Consumible', 0.1, 50, 'Nivel 1: quita veneno y podredumbre de la comida y bebida cercanas. Posible premio de Corkie. Lo puede leer quien tenga el conjuro en la lista de su clase (clerigo, druida, paladin).', 'Ciudadela Sombria'],
  ['pergamino-detectar-magia', 'Pergamino de detectar magia', 'Consumible', 0.1, 50, 'Nivel 1: percibes la magia a 9 m. Concentracion, 10 minutos. Posible premio de Corkie. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, brujo, clerigo, druida, explorador, hechicero, mago, paladin).', 'Ciudadela Sombria'],
  ['pergamino-guia', 'Pergamino de guia', 'Consumible', 0.1, 30, 'Truco: una criatura suma 1d4 a las pruebas de una habilidad. Concentracion, 1 minuto. Posible premio de Corkie. Lo puede leer quien tenga el conjuro en la lista de su clase (clerigo, druida).', 'Ciudadela Sombria'],
  ['pergamino-bayas', 'Pergamino de buenas bayas (Goodberry)', 'Consumible', 0.1, 50, 'Nivel 1: 10 bayas; cada una cura 1 PG y alimenta un dia. Posible premio de Corkie. Lo puede leer quien tenga el conjuro en la lista de su clase (druida, explorador).', 'Ciudadela Sombria'],
  ['pergamino-zancada-larga', 'Pergamino de zancada larga (Longstrider)', 'Consumible', 0.1, 50, 'Nivel 1: +3 m de velocidad durante 1 hora. Posible premio de Felosial. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, druida, explorador, mago).', 'Ciudadela Sombria'],
  ['pergamino-hablar-animales', 'Pergamino de hablar con los animales', 'Consumible', 0.1, 50, 'Nivel 1: te comunicas con bestias durante 10 minutos. Posible premio de Felosial. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, brujo, druida, explorador).', 'Ciudadela Sombria'],
  ['pergamino-ola-atronadora', 'Pergamino de ola atronadora', 'Consumible', 0.1, 50, 'Nivel 1: cubo de 4,5 m; salvacion de Con CD 13 o 2d8 de trueno y empuje de 3 m (mitad si la supera). Posible premio de Rurik. Lo puede leer quien tenga el conjuro en la lista de su clase (bardo, druida, hechicero, mago).', 'Ciudadela Sombria'],

  // ══════════════════════════════════════════════════════════════════
  // LA FORJA DE LA FURIA — Tesoros (Cuentos del Portal Bostezante)
  // ══════════════════════════════════════════════════════════════════
  ['lingote-adamantita', 'Lingote de adamantita', 'Tesoro', 5, 500, 'Metal mas duro conocido. Muy valioso para herreros de elite.', 'Forja de la Furia'],
  ['collar-oro-rubies', 'Collar de oro con rubies (900 PO)', 'Tesoro', 0.3, 900, 'Collar de oro con rubies engarzados hallado en la forja sin usar. Zona de la Forja.', 'Forja de la Furia'],
  ['anillo-almacenamiento', 'Anillo de almacenamiento de conjuros', 'Equipo', 0, 4000, 'Rara (requiere sintonizacion). Guarda hasta 5 niveles de conjuros; el portador puede lanzarlos.', 'Forja de la Furia'],
  ['rubi-1000po', 'Rubi (1.000 PO)', 'Tesoro', 0.05, 1000, 'Piedra preciosa de color rojo transparente. Hallado en la molleja petrea del lacero.', 'Forja de la Furia'],
  ['esmeralda-500po', 'Esmeralda (500 PO)', 'Tesoro', 0.05, 500, 'Piedra preciosa verde brillante. Habia dos en la molleja del lacero.', 'Forja de la Furia'],
  ['esmeralda-espada', 'Espada larga +1 con esmeralda (110 PO)', 'Equipo', 3, 110, 'Espada larga con incrustacion de esmeralda bañada en plata (110 PO). Zona del esqueleto enano.', 'Forja de la Furia'],
  ['pocion-fuerza-gigante', 'Pocion de fuerza de gigante de colina', 'Consumible', 0.5, 200, 'Fuerza se convierte en 21 durante 1 hora. Infrecuente.', 'Forja de la Furia'],
  ['lingote-hierro-negro', 'Lingote de hierro negro', 'Tesoro', 5, 25, 'Hierro de alta calidad de las forjas profundas.', 'Forja de la Furia'],

  // ══════════════════════════════════════════════════════════════════
  // ARMAS — Manual del Jugador 2024 (definidas arriba en WEAPONS_2024)
  // ══════════════════════════════════════════════════════════════════
  ...WEAPON_ITEMS_2024,

  // ══════════════════════════════════════════════════════════════════
  // ARMADURAS — Manual del Jugador 2024
  // Sin entrenamiento: desventaja en pruebas de d20 de Fuerza o Destreza y no puedes lanzar conjuros.
  // ══════════════════════════════════════════════════════════════════
  ['armadura-acolchada', 'Armadura acolchada', 'Equipo', 8, 5, 'Armadura ligera. CA 11 + mod. por Des. Desventaja en Sigilo. 1 minuto para ponerla o quitarla.', PHB_2024],
  ['armadura-cuero', 'Armadura de cuero', 'Equipo', 10, 10, 'Armadura ligera. CA 11 + mod. por Des. 1 minuto para ponerla o quitarla.', PHB_2024],
  ['cuero-tachonado', 'Armadura de cuero tachonado', 'Equipo', 13, 45, 'Armadura ligera. CA 12 + mod. por Des. 1 minuto para ponerla o quitarla.', PHB_2024],
  ['pieles', 'Armadura de pieles', 'Equipo', 12, 10, 'Armadura media. CA 12 + mod. por Des (máx. 2). 5 minutos para ponerla, 1 para quitarla.', PHB_2024],
  ['camisa-malla', 'Camisa de malla', 'Equipo', 20, 50, 'Armadura media. CA 13 + mod. por Des (máx. 2). 5 minutos para ponerla, 1 para quitarla.', PHB_2024],
  ['cota-escamas', 'Cota de escamas', 'Equipo', 45, 50, 'Armadura media. CA 14 + mod. por Des (máx. 2). Desventaja en Sigilo. 5 minutos para ponerla, 1 para quitarla.', PHB_2024],
  ['coraza', 'Coraza', 'Equipo', 20, 400, 'Armadura media. CA 14 + mod. por Des (máx. 2). 5 minutos para ponerla, 1 para quitarla.', PHB_2024],
  ['media-armadura', 'Media armadura', 'Equipo', 40, 750, 'Armadura media. CA 15 + mod. por Des (máx. 2). Desventaja en Sigilo. 5 minutos para ponerla, 1 para quitarla.', PHB_2024],
  ['cota-guarnecida', 'Cota guarnecida', 'Equipo', 40, 30, 'Armadura pesada. CA 14. Desventaja en Sigilo. 10 minutos para ponerla, 5 para quitarla.', PHB_2024],
  ['cota-malla', 'Cota de malla', 'Equipo', 55, 75, 'Armadura pesada. CA 16. Fuerza 13 (si no, -3 m de velocidad). Desventaja en Sigilo. 10 minutos para ponerla, 5 para quitarla.', PHB_2024],
  ['armadura-bandas', 'Armadura de bandas', 'Equipo', 60, 200, 'Armadura pesada. CA 17. Fuerza 15 (si no, -3 m de velocidad). Desventaja en Sigilo. 10 minutos para ponerla, 5 para quitarla.', PHB_2024],
  ['armadura-placas', 'Armadura de placas', 'Equipo', 65, 1500, 'Armadura pesada. CA 18. Fuerza 15 (si no, -3 m de velocidad). Desventaja en Sigilo. 10 minutos para ponerla, 5 para quitarla.', PHB_2024],
  ['escudo', 'Escudo', 'Equipo', 6, 10, '+2 a la CA. Ponerlo o quitarlo: accion de utilizar. Requiere entrenamiento con escudos.', PHB_2024],

  // ══════════════════════════════════════════════════════════════════
  // MUNICION — Manual del Jugador 2024
  // ══════════════════════════════════════════════════════════════════
  ['flecha', 'Flecha', 'Consumible', 0.05, 0.05, 'Municion para arco. Se venden 20 por 1 PO (la aljaba se compra aparte). Tras el combate recuperas la mitad de las usadas.', PHB_2024],
  ['virote', 'Virote', 'Consumible', 0.075, 0.05, 'Municion para ballesta. Se venden 20 por 1 PO (el estuche se compra aparte). Tras el combate recuperas la mitad de los usados.', PHB_2024],
  ['balas-honda', 'Proyectiles de honda (20)', 'Consumible', 1.5, 0.04, 'Municion para honda. Se guardan en una bolsa.', PHB_2024],
  ['dardos-cerbatana', 'Dardos de cerbatana (50)', 'Consumible', 1, 1, 'Municion para cerbatana. Se guardan en una bolsa.', PHB_2024],
  ['balas-arma-fuego', 'Balas de arma de fuego (10)', 'Consumible', 2, 3, 'Municion para mosquete o pistola. Se guardan en una bolsa.', PHB_2024],

  // ══════════════════════════════════════════════════════════════════
  // EQUIPO DE AVENTUREROS — Manual del Jugador 2024
  // ══════════════════════════════════════════════════════════════════
  ['abrojos', 'Abrojos (bolsa)', 'Utilidad', 2, 1, 'Accion de utilizar: cubren un cuadrado de 1,5 m a 1,5 m o menos de ti. Quien entre por primera vez en un turno: salvacion de Des CD 15 o 1 de dano perforante y velocidad 0 hasta el inicio de su siguiente turno. Recogerlos: 10 minutos.', PHB_2024],
  ['aceite-frasco', 'Aceite (frasco)', 'Consumible', 1, 0.1, 'Atacar: cambias un ataque por lanzarlo a 6 m; salvacion de Des (CD 8 + Des + competencia) o queda empapado y recibe 5 de fuego extra si sufre dano de fuego en 1 minuto. Verterlo cubre 1,5 m y, si se prende, arde 2 asaltos (5 de fuego). Combustible: 6 horas en lampara o linterna.', PHB_2024],
  ['acido-vial', 'Acido (vial)', 'Consumible', 1, 25, 'Atacar: cambias un ataque por lanzarlo a una criatura u objeto a 6 m; salvacion de Des (CD 8 + Des + competencia) o 2d6 de dano de acido.', PHB_2024],
  ['agua-bendita', 'Agua bendita (frasco)', 'Consumible', 1, 25, 'Atacar: cambias un ataque por lanzarla a una criatura a 6 m; salvacion de Des (CD 8 + Des + competencia) o 2d8 radiante si es un infernal o un muerto viviente.', PHB_2024],
  ['aljaba', 'Aljaba', 'Utilidad', 1, 1, 'Caben hasta 20 flechas.', PHB_2024],
  ['antitoxina', 'Antitoxina (vial)', 'Consumible', 0, 50, 'Accion adicional: al beberla tienes ventaja en las salvaciones para evitar o terminar el estado envenenado durante 1 hora.', PHB_2024],
  ['antorcha', 'Antorcha', 'Consumible', 1, 0.01, 'Arde 1 hora: luz brillante en 6 m y tenue 6 m mas. Puedes atacar con ella como arma sencilla cuerpo a cuerpo: 1 de dano de fuego.', PHB_2024],
  ['ariete-portatil', 'Ariete portatil', 'Utilidad', 35, 4, '+4 a la prueba de Fuerza para derribar puertas. Ventaja si otro personaje te ayuda.', PHB_2024],
  ['barril', 'Barril', 'Utilidad', 70, 2, 'Caben 160 l de liquido o unos 120 l de mercancia seca.', PHB_2024],
  ['bolas-metal', 'Bolas de metal (bolsa)', 'Utilidad', 2, 1, 'Accion de utilizar: cubren un cuadrado de 3 m a 3 m o menos de ti. Quien entre por primera vez en un turno: salvacion de Des CD 10 o cae derribado. Recogerlas: 10 minutos.', PHB_2024],
  ['bolsa', 'Bolsa', 'Utilidad', 1, 0.5, 'Soporta hasta 3 kg en un volumen de 6 l.', PHB_2024],
  ['botella-cristal', 'Botella de cristal', 'Utilidad', 2, 2, 'Caben 0,75 l de liquido.', PHB_2024],
  ['cadena', 'Cadena', 'Utilidad', 10, 5, 'Accion de utilizar: atas a una criatura agarrada, apresada o incapacitada a 1,5 m con Fue (Atletismo) CD 13; con las piernas atadas queda apresada. Liberarse: Des (Acrobacias) CD 18. Romperla: Fue (Atletismo) CD 20.', PHB_2024],
  ['campana', 'Campana', 'Utilidad', 0, 1, 'Accion de utilizar: suena hasta 18 m de distancia.', PHB_2024],
  ['odre', 'Cantimplora', 'Utilidad', 5, 0.2, 'Caben 2 l de liquido (pesa 2,5 kg llena). Sin agua suficiente te arriesgas a la deshidratacion.', PHB_2024],
  ['catalejo', 'Catalejo', 'Utilidad', 1, 1000, 'Los objetos se ven al doble de su tamano real.', PHB_2024],
  ['cerradura', 'Cerradura', 'Utilidad', 1, 10, 'Viene con llave. Sin ella: herramientas de ladron y Des (Juego de manos) CD 15.', PHB_2024],
  ['cesta', 'Cesta', 'Utilidad', 2, 0.4, 'Soporta hasta 20 kg en 60 l.', PHB_2024],
  ['cofre', 'Cofre', 'Utilidad', 25, 5, 'Caben hasta 360 l de contenido.', PHB_2024],
  ['cordel', 'Cordel', 'Utilidad', 0, 0.1, 'Mide 3 m. Atar un nudo: accion de utilizar.', PHB_2024],
  ['cubo', 'Cubo', 'Utilidad', 2, 0.05, 'Caben 15 l.', PHB_2024],
  ['cuerda-canamo', 'Cuerda (15 m)', 'Utilidad', 5, 1, 'Nudo: Des (Juego de manos) CD 10. Romperla: Fue (Atletismo) CD 20. Puedes atar a una criatura agarrada, apresada o incapacitada; liberarse: Des (Acrobacias) CD 15.', PHB_2024],
  ['ropas-disfraz', 'Disfraz', 'Equipo', 4, 5, 'Ventaja en las pruebas para hacerte pasar por la persona o tipo de persona que representa.', PHB_2024],
  ['escalera', 'Escalera (3 m)', 'Utilidad', 25, 0.1, 'Mide 3 m. Hay que trepar para subir o bajar.', PHB_2024],
  ['espejo', 'Espejo', 'Utilidad', 0.5, 5, 'Espejito de acero: para mirar por las esquinas o reflejar la luz como senal.', PHB_2024],
  ['esposas', 'Esposas', 'Utilidad', 6, 2, 'Accion de utilizar: esposas a una criatura Pequena o Mediana agarrada, apresada o incapacitada con Des (Juego de manos) CD 13. Desventaja en ataques; apresada si estan sujetas. Liberarse: Des CD 20. Romperlas: Fue CD 25. Con llave.', PHB_2024],
  ['estuche-mapa', 'Estuche para mapas o pergaminos', 'Utilidad', 1, 1, 'Caben 10 hojas de papel o 5 de pergamino.', PHB_2024],
  ['estuche-virotes', 'Estuche para virotes', 'Utilidad', 1, 1, 'Caben hasta 20 virotes.', PHB_2024],
  ['frasco', 'Frasco', 'Utilidad', 1, 0.02, 'Caben 0,5 l de liquido.', PHB_2024],
  ['fuego-alquimista', 'Fuego de alquimista (frasco)', 'Consumible', 1, 50, 'Atacar: cambias un ataque por lanzarlo a 6 m; salvacion de Des (CD 8 + Des + competencia) o 1d4 de fuego y empieza a arder.', PHB_2024],
  ['garfio-escalada', 'Garfio de escalada', 'Utilidad', 4, 2, 'Accion de utilizar: lo lanzas a un saliente a 15 m o menos y se engancha con Des (Acrobacias) CD 13. Con una cuerda atada, puedes escalar.', PHB_2024],
  ['jarro', 'Jarro', 'Utilidad', 4, 0.02, 'Caben 4 l de liquido.', PHB_2024],
  ['lampara', 'Lampara', 'Utilidad', 1, 0.5, 'Quema aceite: luz brillante en 4,5 m y tenue 9 m mas. Un frasco dura 6 horas.', PHB_2024],
  ['libro', 'Libro', 'Utilidad', 5, 25, 'Si es veraz y de no ficcion: +5 a las pruebas de Int (Conocimiento arcano, Historia, Naturaleza o Religion) sobre su materia.', PHB_2024],
  ['linterna-ojo-buey', 'Linterna de ojo de buey', 'Utilidad', 2, 10, 'Quema aceite: luz brillante en un cono de 18 m y tenue 18 m mas. Un frasco dura 6 horas.', PHB_2024],
  ['linterna-sorda', 'Linterna sorda', 'Utilidad', 2, 5, 'Quema aceite: luz brillante en 9 m y tenue 9 m mas. Accion adicional: tapada, solo luz tenue en 1,5 m. Un frasco dura 6 horas.', PHB_2024],
  ['lupa', 'Lupa', 'Utilidad', 0, 100, 'Ventaja en pruebas para tasar o inspeccionar un objeto muy detallado. Con sol puede encender yesca en unos 5 minutos.', PHB_2024],
  ['manta', 'Manta', 'Utilidad', 3, 0.5, 'Envuelto en ella: ventaja en salvaciones contra el frio extremo.', PHB_2024],
  ['mapa', 'Mapa', 'Utilidad', 0, 1, 'Si es preciso: +5 a las pruebas de Sab (Supervivencia) para orientarte en el lugar que muestra.', PHB_2024],
  ['mochila', 'Mochila', 'Utilidad', 5, 2, 'Soporta hasta 15 kg en 30 l. Tambien sirve de alforja.', PHB_2024],
  ['olla-hierro', 'Olla de hierro', 'Utilidad', 10, 2, 'Caben 4 l.', PHB_2024],
  ['pala', 'Pala', 'Utilidad', 5, 2, 'Con 1 hora de trabajo cavas un agujero de 1,5 m de lado.', PHB_2024],
  ['palanca', 'Palanqueta', 'Utilidad', 5, 2, 'Ventaja en las pruebas de Fuerza en que se pueda hacer palanca.', PHB_2024],
  ['papel-hoja', 'Papel (hoja)', 'Utilidad', 0, 0.2, 'Caben unas 250 palabras escritas a mano.', PHB_2024],
  ['perfume-vial', 'Perfume (vial)', 'Utilidad', 0, 5, 'Vial de 120 ml. Durante 1 hora: ventaja en Car (Persuasion) para influir en un humanoide indiferente a 1,5 m.', PHB_2024],
  ['pergamino-hoja', 'Pergamino (hoja)', 'Utilidad', 0, 0.1, 'Caben unas 250 palabras escritas a mano.', PHB_2024],
  ['pergamino-conjuro-truco', 'Pergamino de conjuro (truco)', 'Consumible', 0, 30, 'Objeto magico. Si el truco esta en la lista de tu clase, puedes lanzarlo leyendolo, sin componentes materiales. CD 13, ataque +5. Se desintegra al usarlo.', PHB_2024],
  ['pergamino-conjuro-n1', 'Pergamino de conjuro (nivel 1)', 'Consumible', 0, 50, 'Objeto magico. Si el conjuro esta en la lista de tu clase, puedes lanzarlo leyendolo, sin componentes materiales. CD 13, ataque +5. Se desintegra al usarlo.', PHB_2024],
  ['petate', 'Petate', 'Utilidad', 7, 1, 'Para una criatura Pequena o Mediana. Dentro de el superas automaticamente las salvaciones contra el frio extremo.', PHB_2024],
  ['pluma-escribir', 'Pluma', 'Utilidad', 0, 0.02, 'Para escribir o dibujar con tinta.', PHB_2024],
  ['pocion-curacion', 'Pocion de curacion', 'Consumible', 0.5, 50, 'Objeto magico. Accion adicional: la bebes o se la das a una criatura a 1,5 m. Recupera 2d4 + 2 PG.', PHB_2024],
  ['polipasto', 'Polipasto', 'Utilidad', 5, 1, 'Levantas hasta cuatro veces el peso que puedes levantar normalmente.', PHB_2024],
  ['pinchos-hierro', 'Puntas de hierro (10)', 'Utilidad', 5, 1, 'Accion de utilizar: clavas una con un objeto romo para atrancar una puerta o atar una cuerda o cadena.', PHB_2024],
  ['racion', 'Raciones (1 dia)', 'Consumible', 2, 0.5, 'Cecina, fruta seca, galletas y frutos secos para un dia. Ver Desnutricion en el glosario.', PHB_2024],
  ['red', 'Red', 'Equipo', 3, 1, 'Atacar: cambias un ataque por lanzarla a una criatura a 4,5 m; salvacion de Des (CD 8 + Des + competencia) o queda apresada (Enorme o mayor la supera). Liberarse: accion y Fue (Atletismo) CD 10, o destruir la red (CA 10, 5 PG).', PHB_2024],
  ['ropa-calidad', 'Ropas de calidad', 'Equipo', 6, 15, 'Telas caras y detalles elaborados. Algunos eventos y lugares solo admiten gente vestida asi.', PHB_2024],
  ['ropa-viajero', 'Ropas de viaje', 'Equipo', 4, 2, 'Prendas resistentes para viajar por distintos entornos.', PHB_2024],
  ['saco', 'Saco', 'Utilidad', 0.5, 0.01, 'Soporta hasta 15 kg en 30 l.', PHB_2024],
  ['saquito-componentes', 'Saquito de componentes', 'Utilidad', 2, 25, 'Contiene todos los componentes materiales gratuitos de tus conjuros.', PHB_2024],
  ['silbato-supervivencia', 'Silbato de supervivencia', 'Utilidad', 0, 0.05, 'Accion de utilizar: se oye a 180 m.', PHB_2024],
  ['tienda-dos-personas', 'Tienda', 'Utilidad', 20, 2, 'Pueden dormir dos criaturas Pequenas o Medianas.', PHB_2024],
  ['tinta-botella', 'Tinta (frasco de 30 ml)', 'Utilidad', 0, 10, 'Basta para unas 500 paginas.', PHB_2024],
  ['trampa-caza', 'Trampa para cazar', 'Utilidad', 25, 5, 'Accion de utilizar: la colocas. Quien la pise: salvacion de Des CD 13 o 1d4 perforante y velocidad 0; queda atada a la cadena. Liberarse: Fue (Atletismo) CD 13; cada fallo hace 1 perforante.', PHB_2024],
  ['tunica', 'Tunica', 'Equipo', 4, 1, 'Prenda vocacional o ceremonial. Algunos lugares solo admiten gente con ciertos colores o simbolos.', PHB_2024],
  ['utiles-escalada', 'Utiles de escalada', 'Utilidad', 12, 25, 'Arnes, guantes, pitones y puntas. Accion de utilizar: te anclas; no caes mas de 7,5 m ni te alejas mas de 7,5 m del anclaje.', PHB_2024],
  ['utiles-sanador', 'Utiles de sanador', 'Utilidad', 3, 5, '10 usos. Accion de utilizar: estabilizas a una criatura a 0 PG sin prueba de Sab (Medicina).', PHB_2024],
  ['vara', 'Vara (3 m)', 'Utilidad', 7, 0.05, 'Tocas algo a 3 m. Ventaja en Fue (Atletismo) para saltar si te impulsas con ella.', PHB_2024],
  ['vela', 'Vela', 'Consumible', 0, 0.01, 'Durante 1 hora: luz brillante en 1,5 m y tenue 1,5 m mas.', PHB_2024],
  ['veneno-basico', 'Veneno basico (vial)', 'Consumible', 0, 100, 'Accion adicional: impregnas un arma o hasta 3 municiones. Con dano cortante o perforante suman 1d4 de veneno. Dura 1 minuto o hasta que haga dano.', PHB_2024],
  ['vial', 'Vial', 'Utilidad', 0, 1, 'Caben 120 ml de liquido.', PHB_2024],
  ['yesquero', 'Yesquero', 'Utilidad', 1, 0.5, 'Accion adicional: prende una antorcha, lampara, linterna o vela. Cualquier otro fuego: 1 minuto.', PHB_2024],

  // Paquetes de equipo
  ['paquete-artista', 'Paquete de artista', 'Utilidad', 58.5, 40, 'Campana, cantimplora, 3 disfraces, espejo, 8 frascos de aceite, linterna de ojo de buey, mochila, petate, raciones para 9 dias y yesquero.', PHB_2024],
  ['paquete-diplomatico', 'Paquete de diplomatico', 'Utilidad', 39, 39, 'Cofre, 2 estuches para mapas o pergaminos, 4 frascos de aceite, 5 hojas de papel, 5 de pergamino, lampara, perfume, 5 plumas, ropas de calidad, tinta y yesquero.', PHB_2024],
  ['paquete-erudito', 'Paquete de erudito', 'Utilidad', 22, 40, '10 frascos de aceite, 10 hojas de pergamino, lampara, libro, mochila, pluma, tinta y yesquero.', PHB_2024],
  ['paquete-explorador', 'Paquete de explorador', 'Utilidad', 55, 10, '10 antorchas, cantimplora, cuerda, 2 frascos de aceite, mochila, petate, raciones para 10 dias y yesquero.', PHB_2024],
  ['paquete-explorador-mazmorras', 'Paquete de explorador de mazmorras', 'Utilidad', 55, 12, 'Abrojos, 10 antorchas, cantimplora, cuerda, 2 frascos de aceite, mochila, palanqueta, raciones para 10 dias y yesquero.', PHB_2024],
  ['paquete-ladron', 'Paquete de ladron', 'Utilidad', 42, 16, 'Bolas de metal, campana, cantimplora, cuerda, 7 frascos de aceite, linterna sorda, mochila, palanqueta, raciones para 5 dias, 10 velas y yesquero.', PHB_2024],
  ['paquete-sacerdote', 'Paquete de sacerdote', 'Utilidad', 29, 33, 'Agua bendita, lampara, manta, mochila, raciones para 7 dias, tunica y yesquero.', PHB_2024],

  // Canalizadores (arcanos: brujo, hechicero, mago; druidicos: druida, explorador; sagrados: clerigo, paladin)
  ['cristal-arcano', 'Cristal (canalizador arcano)', 'Equipo', 1, 10, 'Canalizador arcano para brujos, hechiceros y magos.', PHB_2024],
  ['baston-arcano', 'Baston (canalizador arcano)', 'Equipo', 4, 5, 'Canalizador arcano. Tambien sirve como baston (arma).', PHB_2024],
  ['orbe-arcano', 'Orbe (canalizador arcano)', 'Equipo', 3, 20, 'Canalizador arcano para brujos, hechiceros y magos.', PHB_2024],
  ['vara-arcana', 'Vara (canalizador arcano)', 'Equipo', 2, 10, 'Canalizador arcano para brujos, hechiceros y magos.', PHB_2024],
  ['varita-arcana', 'Varita (canalizador arcano)', 'Equipo', 1, 10, 'Canalizador arcano para brujos, hechiceros y magos.', PHB_2024],
  ['rama-muerdago', 'Rama de muerdago (canalizador druidico)', 'Equipo', 0, 1, 'Canalizador druidico para druidas y exploradores.', PHB_2024],
  ['baston-druidico', 'Baston de madera (canalizador druidico)', 'Equipo', 4, 5, 'Canalizador druidico. Tambien sirve como baston (arma).', PHB_2024],
  ['varita-tejo', 'Varita de tejo (canalizador druidico)', 'Equipo', 1, 10, 'Canalizador druidico para druidas y exploradores.', PHB_2024],
  ['simbolo-sagrado-amuleto', 'Simbolo sagrado (amuleto)', 'Equipo', 1, 5, 'Canalizador sagrado para clerigos y paladines. Puesto o sostenido.', PHB_2024],
  ['simbolo-sagrado-emblema', 'Simbolo sagrado (emblema)', 'Equipo', 0, 5, 'Canalizador sagrado para clerigos y paladines. En tela o en un escudo.', PHB_2024],
  ['relicario', 'Simbolo sagrado (relicario)', 'Equipo', 2, 5, 'Canalizador sagrado para clerigos y paladines. Se sostiene.', PHB_2024],
  ['libro-conjuros', 'Libro de conjuros', 'Utilidad', 3, 50, 'Libro del mago con sus conjuros de mago.', PHB_2024],

  // ══════════════════════════════════════════════════════════════════
  // POCIONES DE CURACION (objetos magicos). Beber o dar una: accion adicional.
  // ══════════════════════════════════════════════════════════════════
  ['pocion-curacion-mayor', 'Pocion de curacion mayor', 'Consumible', 0.5, 250, 'Infrecuente. Accion adicional: la bebes o se la das a una criatura a 1,5 m. Recupera 4d4 + 4 PG.', 'DMG'],
  ['pocion-curacion-superior', 'Pocion de curacion superior', 'Consumible', 0.5, 2500, 'Rara. Accion adicional: la bebes o se la das a una criatura a 1,5 m. Recupera 8d4 + 8 PG.', 'DMG'],
  ['pocion-curacion-suprema', 'Pocion de curacion suprema', 'Consumible', 0.5, 25000, 'Muy rara. Accion adicional: la bebes o se la das a una criatura a 1,5 m. Recupera 10d4 + 20 PG.', 'DMG'],

  // ══════════════════════════════════════════════════════════════════
  // HERRAMIENTAS — Manual del Jugador 2024. Con competencia sumas tu bonificador;
  // si ademas eres competente en la habilidad de la prueba, tienes ventaja.
  // ══════════════════════════════════════════════════════════════════
  ['herr-albanil', 'Herramientas de albanil', 'Utilidad', 8, 10, 'Fuerza. Utilizar: esculpir un simbolo o un agujero en piedra (CD 10). Fabricar: polipasto.', PHB_2024],
  ['herr-alfarero', 'Herramientas de alfarero', 'Utilidad', 3, 10, 'Inteligencia. Utilizar: saber que contuvo un objeto de ceramica en las ultimas 24 horas (CD 15). Fabricar: jarro, lampara.', PHB_2024],
  ['herr-carpintero', 'Herramientas de carpintero', 'Utilidad', 6, 8, 'Fuerza. Utilizar: sellar o forzar una puerta o recipiente (CD 20). Fabricar: baston, garrote, garrote grande, antorcha, ariete, barril, cofre, escalera, vara.', PHB_2024],
  ['herr-cartografo', 'Herramientas de cartografo', 'Utilidad', 6, 15, 'Sabiduria. Utilizar: dibujar un mapa de una zona pequena (CD 15). Fabricar: mapa.', PHB_2024],
  ['herr-curtidor', 'Herramientas de curtidor', 'Utilidad', 5, 5, 'Destreza. Utilizar: anadir un diseno a un objeto de cuero (CD 10). Fabricar: honda, latigo, armaduras de cuero, cuero tachonado y pieles, aljaba, bolsa, cantimplora, estuches, mochila, pergamino.', PHB_2024],
  ['herr-ebanista', 'Herramientas de ebanista', 'Utilidad', 5, 1, 'Destreza. Utilizar: tallar un dibujo en madera (CD 10). Fabricar: baston, garrotes, armas a distancia (salvo honda, mosquete y pistola), canalizadores arcanos y druidicos, dardos, flechas, pluma, virotes.', PHB_2024],
  ['herr-herrero', 'Herramientas de herrero', 'Utilidad', 8, 20, 'Fuerza. Utilizar: forzar una puerta o recipiente (CD 20). Fabricar: armas cuerpo a cuerpo (salvo baston, garrotes y latigo), armaduras medias (salvo pieles) y pesadas, abrojos, bolas de metal, cadena, cubo, garfio, olla, palanqueta, puntas de hierro, proyectiles y balas.', PHB_2024],
  ['herr-joyero', 'Herramientas de joyero', 'Utilidad', 2, 25, 'Inteligencia. Utilizar: discernir el valor de una gema (CD 15). Fabricar: canalizador arcano, simbolo sagrado.', PHB_2024],
  ['herr-manitas', 'Herramientas de manitas', 'Utilidad', 10, 50, 'Destreza. Utilizar: montar un objeto Diminuto de chatarra que se desarma en 1 minuto (CD 20). Fabricar: mosquete, pistola, campana, cerradura, espejo, esposas, frasco, linternas, pala, silbato, trampa para cazar, yesquero.', PHB_2024],
  ['herr-soplador', 'Herramientas de soplador de vidrio', 'Utilidad', 5, 30, 'Inteligencia. Utilizar: saber que contuvo un objeto de vidrio en las ultimas 24 horas (CD 15). Fabricar: botella de cristal, catalejo, lupa, vial.', PHB_2024],
  ['herr-tejedor', 'Herramientas de tejedor', 'Utilidad', 5, 1, 'Destreza. Utilizar: remendar una prenda o coser un diseno Diminuto (CD 10). Fabricar: armadura acolchada, cesta, cordel, cuerda, manta, petate, red, ropas, saco, tienda, tunica.', PHB_2024],
  ['herr-zapatero', 'Herramientas de zapatero', 'Utilidad', 5, 5, 'Destreza. Utilizar: modificar un calzado para dar ventaja en la siguiente prueba de Des (Acrobacias) de quien lo lleve (CD 10). Fabricar: utiles de escalada.', PHB_2024],
  ['suministros-alquimista', 'Suministros de alquimista', 'Utilidad', 8, 50, 'Inteligencia. Utilizar: identificar una sustancia (CD 15) o encender un fuego (CD 15). Fabricar: aceite, acido, fuego de alquimista, papel, perfume, saquito de componentes.', PHB_2024],
  ['suministros-caligrafos', 'Suministros de caligrafo', 'Utilidad', 5, 10, 'Destreza. Utilizar: escribir un texto con florituras imposible de falsificar (CD 15). Fabricar: pergamino de conjuro, tinta.', PHB_2024],
  ['suministros-cervecero', 'Suministros de cervecero', 'Utilidad', 9, 20, 'Inteligencia. Utilizar: detectar bebida envenenada (CD 15) o identificar un alcohol (CD 10). Fabricar: antitoxina.', PHB_2024],
  ['suministros-pintor', 'Suministros de pintor', 'Utilidad', 5, 10, 'Sabiduria. Utilizar: pintar una imagen reconocible de algo que hayas visto (CD 10). Fabricar: canalizador druidico, simbolo sagrado.', PHB_2024],
  ['utiles-cocinero', 'Utiles de cocinero', 'Utilidad', 8, 1, 'Sabiduria. Utilizar: mejorar el sabor de la comida (CD 10) o detectar comida podrida o envenenada (CD 15). Fabricar: raciones.', PHB_2024],
  ['herr-ladron', 'Herramientas de ladron', 'Utilidad', 1, 25, 'Destreza. Utilizar: forzar una cerradura (CD 15) o desarmar una trampa (CD 15).', PHB_2024],
  ['herr-navegante', 'Herramientas de navegante', 'Utilidad', 2, 25, 'Sabiduria. Utilizar: trazar un rumbo (CD 10) o determinar tu posicion mirando las estrellas (CD 15).', PHB_2024],
  ['utiles-envenenador', 'Utiles de envenenador', 'Utilidad', 2, 50, 'Inteligencia. Utilizar: detectar un objeto envenenado (CD 10). Fabricar: veneno basico.', PHB_2024],
  ['utiles-herborista', 'Utiles de herborista', 'Utilidad', 3, 5, 'Inteligencia. Utilizar: identificar una planta (CD 10). Fabricar: antitoxina, pocion de curacion, utiles de sanador, vela.', PHB_2024],
  ['utiles-disfraz', 'Utiles para disfrazarse', 'Utilidad', 3, 25, 'Carisma. Utilizar: maquillar (CD 10). Fabricar: disfraz.', PHB_2024],
  ['utiles-falsificar', 'Utiles para falsificar', 'Utilidad', 5, 15, 'Destreza. Utilizar: imitar la letra de alguien en 10 palabras o menos (CD 15) o duplicar un sello de cera (CD 20).', PHB_2024],

  // Juegos (Sabiduria. Utilizar: distinguir si alguien hace trampas (CD 10) o ganar la partida (CD 20))
  ['ajedrez-dragon', 'Ajedrez dragon', 'Utilidad', 0, 1, 'Juego. Sabiduria. Utilizar: detectar trampas (CD 10) o ganar la partida (CD 20).', PHB_2024],
  ['tres-dragones', 'Apuesta de los tres dragones', 'Utilidad', 0, 1, 'Juego de cartas. Sabiduria. Utilizar: detectar trampas (CD 10) o ganar la partida (CD 20).', PHB_2024],
  ['dados', 'Dados', 'Utilidad', 0, 0.1, 'Juego. Sabiduria. Utilizar: detectar trampas (CD 10) o ganar la partida (CD 20).', PHB_2024],
  ['naipes', 'Naipes', 'Utilidad', 0, 0.5, 'Juego. Sabiduria. Utilizar: detectar trampas (CD 10) o ganar la partida (CD 20).', PHB_2024],

  // Instrumentos musicales (Carisma. Utilizar: tocar una melodia conocida (CD 10) o improvisar una cancion (CD 15))
  ['chirimia', 'Chirimia', 'Utilidad', 1, 2, 'Instrumento de viento. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],
  ['cuerno-musical', 'Cuerno (instrumento)', 'Utilidad', 2, 3, 'Instrumento de viento. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],
  ['dulcemele', 'Dulcemele', 'Utilidad', 10, 25, 'Instrumento de cuerda percutida. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],
  ['flauta', 'Flauta', 'Utilidad', 1, 2, 'Instrumento de viento. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],
  ['flauta-pan', 'Flauta de pan', 'Utilidad', 2, 12, 'Instrumento de viento. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],
  ['gaita', 'Gaita', 'Utilidad', 6, 30, 'Instrumento de viento. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],
  ['laud', 'Laud', 'Utilidad', 2, 35, 'Instrumento de cuerda. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],
  ['lira', 'Lira', 'Utilidad', 2, 30, 'Instrumento de cuerda. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],
  ['tambor', 'Tambor', 'Utilidad', 3, 6, 'Instrumento de percusion. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],
  ['viola', 'Viola', 'Utilidad', 1, 30, 'Instrumento de cuerda frotada. Carisma: melodia conocida (CD 10) o improvisar (CD 15).', PHB_2024],

  // ══════════════════════════════════════════════════════════════════
  // MONTURAS Y VEHICULOS — Manual del Jugador 2024
  // Tirando de un vehiculo, un animal arrastra hasta 5 veces su capacidad de carga.
  // ══════════════════════════════════════════════════════════════════
  ['caballo-guerra', 'Caballo de guerra', 'Utilidad', 0, 400, 'Montura. Capacidad de carga 270 kg.', PHB_2024],
  ['caballo-monta', 'Caballo de monta', 'Utilidad', 0, 75, 'Montura. Capacidad de carga 240 kg.', PHB_2024],
  ['caballo-tiro', 'Caballo de tiro', 'Utilidad', 0, 50, 'Animal de tiro. Capacidad de carga 270 kg.', PHB_2024],
  ['camello', 'Camello', 'Utilidad', 0, 50, 'Montura. Capacidad de carga 225 kg.', PHB_2024],
  ['elefante', 'Elefante', 'Utilidad', 0, 200, 'Montura. Capacidad de carga 660 kg.', PHB_2024],
  ['mastin', 'Mastin', 'Utilidad', 0, 25, 'Capacidad de carga 97,5 kg.', PHB_2024],
  ['burro-mula', 'Mula', 'Utilidad', 0, 8, 'Animal de carga. Capacidad de carga 210 kg.', PHB_2024],
  ['poni', 'Poni', 'Utilidad', 0, 30, 'Montura. Capacidad de carga 112,5 kg.', PHB_2024],
  ['barda', 'Barda (armadura de montura)', 'Utilidad', 0, 0, 'Cualquier armadura puede comprarse como barda: cuesta el cuadruple y pesa el doble.', PHB_2024],
  ['alimento-animal', 'Alimento para animales (1 dia)', 'Consumible', 10, 0.05, 'Comida para una montura durante un dia.', PHB_2024],
  ['establo', 'Estabulado (1 dia)', 'Consumible', 0, 0.5, 'Cuadra y cuidados para una montura durante un dia.', PHB_2024],
  ['silla-monta', 'Silla de monta', 'Utilidad', 25, 10, 'Incluye bocado, bridas y riendas.', PHB_2024],
  ['silla-militar', 'Silla militar', 'Utilidad', 30, 20, 'Ventaja en las pruebas para permanecer montado.', PHB_2024],
  ['silla-exotica', 'Silla exotica', 'Utilidad', 40, 60, 'Necesaria para montar una montura acuatica o voladora.', PHB_2024],
  ['carreta', 'Carreta', 'Utilidad', 200, 15, 'Vehiculo de dos ruedas tirado por animales.', PHB_2024],
  ['carro', 'Carro', 'Utilidad', 400, 35, 'Vehiculo de cuatro ruedas tirado por animales.', PHB_2024],
  ['carruaje', 'Carruaje', 'Utilidad', 600, 100, 'Vehiculo cerrado para pasajeros tirado por animales.', PHB_2024],
  ['carro-guerra', 'Carro de guerra', 'Utilidad', 100, 250, 'Vehiculo ligero de combate tirado por animales.', PHB_2024],
  ['trineo', 'Trineo', 'Utilidad', 300, 20, 'Vehiculo para nieve o hielo tirado por animales.', PHB_2024],

  // ══════════════════════════════════════════════════════════════════
  // PIEDRAS PRECIOSAS — Valores oficiales DMG
  // ══════════════════════════════════════════════════════════════════
  ['gema-10po', 'Piedra preciosa (10 PO)', 'Tesoro', 0.02, 10, 'Azurita, agata con franjas, cuarzo azul, ojo de agata, hematita, lapislazuli, malaquita, agata musgosa, obsidiana, rodocrosita, ojo de tigre o turquesa.', 'General'],
  ['gema-50po', 'Piedra preciosa (50 PO)', 'Tesoro', 0.02, 50, 'Jaspe sanguineo, cornalina, crisoprasa, citrino, jaspe, piedra de luna, onix, cuarzo, sardonica, cuarzo rosa estrellado o zirconita.', 'General'],
  ['gema-100po', 'Piedra preciosa (100 PO)', 'Tesoro', 0.02, 100, 'Alejandrita, aguamarina, perla negra, espinela azul, peridoto o topacio.', 'General'],
  ['gema-500po', 'Piedra preciosa (500 PO)', 'Tesoro', 0.02, 500, 'Ambar, amatista, crisoberilo, coral, granate, jade, azabache, perla, espinela o turmalina.', 'General'],
  ['gema-1000po', 'Piedra preciosa (1.000 PO)', 'Tesoro', 0.02, 1000, 'Opalo negro, zafiro azul, esmeralda, opalo de fuego, opalo, rubi estrella, zafiro estrella o zafiro amarillo.', 'General'],
  ['gema-5000po', 'Piedra preciosa (5.000 PO)', 'Tesoro', 0.02, 5000, 'Zafiro negro, diamante, jacinto o rubi.', 'General'],

  // Objetos magicos de la Guia del DM 2024 (MAGIC_2024, arriba).
  ...MAGIC_ITEMS_2024,

  // ── Comida, bebida y alojamiento (Old Boar Inn, Oakhurst) — precios del Manual del Jugador 2024 ──
  ['cerveza-garon', 'Jarra de cerveza', 'Consumible', 1, 0.04, 'Cerveza simple y espumosa que sirve Garon. Lo que toma todo el pueblo.', PHB_2024],
  ['vino-barato', 'Vino comun (botella)', 'Consumible', 1.5, 0.2, 'Vino sencillo, algo agrio. Lo unico que ofrece Garon aparte de cerveza.', PHB_2024],
  ['pan-hogaza', 'Pan (hogaza)', 'Consumible', 1, 0.02, 'Pan del dia, recien horneado.', PHB_2024],
  ['queso-cuna', 'Queso (cuna)', 'Consumible', 0.5, 0.1, 'Queso curado de la zona.', PHB_2024],
  ['comida-pobre', 'Comida pobre', 'Consumible', 1, 0.02, 'Sopa de papas, pan duro y algo de tocino. Llena el estomago, nada mas.', PHB_2024],
  ['comida-comun', 'Comida modesta (estofado del Jabali Viejo)', 'Consumible', 1, 0.1, 'El plato del dia: estofado de carne con verduras de la huerta. Decente para un pueblo como Oakhurst.', PHB_2024],
  ['habitacion-comun', 'Estancia pobre (cuarto comun)', 'Consumible', 0, 0.1, 'Una manta y un rincon en el cuarto compartido sobre la taberna, por una noche. Ronquidos incluidos.', PHB_2024],
  ['habitacion-decente', 'Estancia modesta (habitacion propia)', 'Consumible', 0, 0.5, 'Lo mejor que ofrece Garon: una habitacion con puerta, una cama y una vela, por una noche. Nada lujoso, pero privado.', PHB_2024],
];

// Pociones del DMG: en 2024 beber o dar una pocion es una accion adicional.
ITEM_DATABASE_2024.forEach((entry) => {
  if (entry[0].startsWith("pocion-") && !entry[5].includes("Accion adicional")) {
    entry[5] += " Beberla o darla a una criatura a 1,5 m: accion adicional.";
  }
});
// Ranuras de equipo para los objetos 2024 que no tienen una fija en SLOT_BY_ITEM.
WEAPONS_2024.forEach(([id, , , props]) => {
  if (!SLOT_BY_ITEM[id]) SLOT_BY_ITEM[id] = props.startsWith("A dos manos") ? "two-hands" : "main-hand";
});
["cristal-arcano", "baston-arcano", "orbe-arcano", "vara-arcana", "varita-arcana", "rama-muerdago", "baston-druidico",
  "varita-tejo", "simbolo-sagrado-amuleto", "simbolo-sagrado-emblema", "relicario"].forEach((id) => { SLOT_BY_ITEM[id] = "focus"; });
Object.assign(SLOT_BY_ITEM, { red: "main-hand", "ropa-calidad": "body", tunica: "body", "ropas-disfraz": "body", aljaba: "back" });
// Armas ligeras: con una ya en la mano principal, otra ligera va a la mano secundaria (combate con dos armas).
const LIGHT_WEAPONS = new Set(WEAPONS_2024.filter(([, , , props]) => /^liger|, liger/i.test(props)).map(([id]) => id));
["daga-ceremonial", "daga-ponzona", "cimitarra-velocidad", "garra-silvana"].forEach((id) => LIGHT_WEAPONS.add(id));
// Tesoros del modulo que se equipan.
Object.assign(SLOT_BY_ITEM, {
  despedazadora: "main-hand", "armadura-bandas-hucrele": "armor", "daga-ceremonial": "main-hand", "esmeralda-espada": "main-hand", "antorcha-verde": "off-hand",
  "varita-enmaranar": "focus", "anillo-almacenamiento": "ring", "flecha-magica": "other", "silbato-llamador-nocturno": "other",
});
// Objetos magicos: ranura segun el tipo de objeto (como en D&D: una armadura, un escudo, dos anillos,
// un objeto por parte del cuerpo; cualquier otro objeto se lleva encima sin ocupar ranura).
const MAGIC_SLOT_RULES = [
  [/^(negrarma|arco-energia|arco-juramentado|garrote-grande-atronador)$/, "two-hands"],
  [/^(arma-|matadragones|matagigantes|maza-|daga-|espada-|filo-|defensora|vengadora|hoja-lunar|hierro-escarcha|ladrona-|hacha-|lengua-fuego|laud-acometida|martillo-|garra-|cimitarra-|jabalina-|tridente-|oleaje|rotundo|baston-acrobata)/, "main-hand"],
  [/^(armadura-|malla-|cota-)/, "armor"],
  [/^escudo-/, "shield"],
  [/^anillo-/, "ring"],
  [/^(amuleto-|talisman|talismán|collar-|colgante-|medallón-|escarabajo-)/, "neck"],
  [/^(capa-|manto-|alas-)/, "back"],
  [/^(botas-|babuchas-)/, "feet"],
  [/^(guantes-|guanteletes-|vendas-)/, "hands"],
  [/^brazales-/, "arms"],
  [/^cinturon-/, "belt"],
  [/^(yelmo-|sombrero-|diadema-|gorro-)/, "head"],
  [/^(anteojos-|ojo-)/, "eyes"],
  [/^(tunica-|ropas-)/, "body"],
  [/^(baston-|vara-|varita-|cetro-|orbe-)/, "focus"],
];
MAGIC_2024.forEach(([id]) => {
  if (SLOT_BY_ITEM[id] || MAGIC_CONSUMABLE_2024.test(id)) return;
  const rule = MAGIC_SLOT_RULES.find(([pattern]) => pattern.test(id));
  SLOT_BY_ITEM[id] = rule ? rule[1] : "other";
});
SLOT_BY_ITEM["orbe-dragones"] = "other";

let ITEM_DATABASE = ITEM_DATABASE_2024;

// Items that belong in the "Mochila" tab (Historia/Utilidad)
const MOCHILA_CATEGORIES = ["Utilidad", "Historia"];

// Display order for equipped slots
const SLOT_ORDER = [
  "body", "armor", "head", "eyes", "neck", "arms", "hands", "feet", "back", "belt",
  "ring", "ring-left", "ring-right",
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
// PIN por personaje. Vacio = sin PIN (cualquiera puede abrir ese personaje).
// Pendiente: definir los PIN del grupo 2024.
const CHARACTER_PASSWORDS = {};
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

// ══════════════════════════════════════════════════════════════════
// GRUPO 2024 — La Ciudadela Sombria (campana nueva, reglas D&D 2024)
// Datos tomados de las fichas de Nivel20 de cada jugador.
// Inventario: [id, nombre, cantidad, categoria, descripcion, ranura, peso (lb), precio (PO)]
// ══════════════════════════════════════════════════════════════════
const SKILL_INFO = [
  ["Acrobacias", "Des", "Mantener el equilibrio, caer de pie o escapar de un agarre con movimiento."],
  ["Atletismo", "Fue", "Trepar, nadar, saltar o forcejear cuerpo a cuerpo."],
  ["Conocimiento arcano", "Int", "Reconocer magia, conjuros y objetos magicos."],
  ["Engano", "Car", "Mentir de forma convincente o fingir intenciones."],
  ["Historia", "Int", "Recordar datos sobre el pasado, reinos y guerras."],
  ["Interpretacion", "Car", "Actuar, cantar o entretener a un publico."],
  ["Intimidacion", "Car", "Presionar a alguien con amenazas o presencia."],
  ["Investigacion", "Int", "Buscar pistas y atar cabos a partir de evidencia."],
  ["Juego de Manos", "Des", "Robar bolsillos, esconder objetos, trucos de manos."],
  ["Medicina", "Sab", "Estabilizar heridos y diagnosticar dolencias."],
  ["Naturaleza", "Int", "Reconocer flora, fauna y terreno."],
  ["Percepcion", "Sab", "Notar detalles a simple vista o al escuchar."],
  ["Perspicacia", "Sab", "Detectar mentiras e intenciones ajenas."],
  ["Persuasion", "Car", "Convencer con buenos modos o argumentos honestos."],
  ["Religion", "Int", "Conocer deidades, ritos y doctrinas."],
  ["Sigilo", "Des", "Moverte sin ser visto ni oido."],
  ["Supervivencia", "Sab", "Rastrear, orientarte y sobrevivir a la intemperie."],
  ["Trato con Animales", "Sab", "Calmar o manejar animales."],
];
// mods: los 18 modificadores en el orden de SKILL_INFO. prof: nombres con competencia.
function buildSkills(mods, prof = []) {
  return SKILL_INFO.map(([name, stat, text], i) => ({
    name, stat, mod: mods[i], text: prof.includes(name) ? `${text} (competente)` : text,
  }));
}

const initialCharacters = [
  {
    id: "kelsier", name: "Kelsier", player: "", initials: "KE", identity: "Guerrero infernal",
    portrait: "portrait-kelsier.svg",
    appearance: "Piel cenicienta, cuernos rojos y contextura gruesa. Viste cota de malla y lleva lanza y arco corto.",
    story: "Soldado del Underdark que mato a su propio senor al descubrir que su hija seria sacrificada a una entidad infernal. No logro rescatarla. Declarado traidor, solo busca encontrarla, sin importar el precio.",
    condition: "Sin condiciones.",
    languages: ["Comun", "Infracomun (natal)"],
    backgroundName: "Soldado Traidor",
    backgroundText: "Sirvio como soldado a un noble del Underdark hasta que descubrio que su hija seria ofrecida en sacrificio. Su trasfondo le da entrenamiento militar y la dote Atacante salvaje.",
    storyLong: [
      { title: "La lealtad rota", text: "Su lealtad termino al descubrir que su hija seria ofrecida en sacrificio a una entidad infernal para asegurar el poder de su senor." },
      { title: "El traidor", text: "Consumido por la rabia, Kelsier asesino al noble, pero no consiguio rescatar a su hija. Desde entonces fue declarado traidor y perseguido por su antiguo pueblo." },
      { title: "Lo que busca", text: "Abandono el Underdark cargando con la culpa de haber perdido lo unico que realmente amaba. No busca perdon ni redencion; su unico proposito es encontrar a su hija." },
    ],
    traits: [
      { group: "Infernal", name: "Vision en la oscuridad", text: "Ves en la oscuridad hasta 18 metros." },
      { group: "Infernal", name: "Legado infernal", text: "Resistencia al dano de fuego. Conoces el truco Descarga de fuego; a nivel 3 aprendes Represion infernal y a nivel 5 Oscuridad." },
      { group: "Infernal", name: "Presencia sobrenatural", text: "Conoces el truco Taumaturgia." },
      { group: "Guerrero", name: "Estilo de combate: armas a dos manos", text: "Con un arma a dos manos o versatil empunada a dos manos, cualquier 1 o 2 en los dados de dano cuenta como 3." },
      { group: "Guerrero", name: "Tomar aliento", text: "Accion adicional: recuperas 1d10 + 1 PG. 2 usos; recuperas 1 tras descanso corto y todos tras descanso largo." },
      { group: "Guerrero", name: "Maestria con armas", text: "Puedes usar la maestria de 3 tipos de arma. Tras un descanso largo puedes cambiar una." },
      { group: "Dote", name: "Atacante salvaje", text: "Una vez por turno, al acertar con un arma, tiras dos veces los dados de dano y usas el resultado que prefieras." },
    ],
    savingThrows: { Fuerza: 5, Destreza: 2, Constitucion: 4, Inteligencia: 1, Sabiduria: 0, Carisma: -1 },
    skills: buildSkills([2, 5, 1, -1, 1, -1, 1, 1, 2, 0, 1, 2, 0, 1, 1, 2, 0, 0], ["Atletismo", "Intimidacion", "Percepcion", "Persuasion"]),
    combatActions: [
      { title: "Lanza", text: "+5 para impactar. 1d6 + 3 perforante (1d8 + 3 a dos manos). Arrojadiza 6/18 m. Maestria Debilitar: si impactas, el objetivo tiene desventaja en su siguiente tirada de ataque antes del inicio de tu proximo turno." },
      { title: "Arco corto", text: "+4 para impactar. 1d6 + 2 perforante. Municion 24/96 m, a dos manos. Maestria Molestar: si impactas, tienes ventaja en tu siguiente ataque contra ese objetivo." },
      { title: "Tomar aliento", text: "Accion adicional: 1d10 + 1 PG. 2 usos." },
    ],
    photos: [], sessionLog: [],
    stats: { level: 1, hp: 12, maxHp: 12, ac: 16, initiative: 2, speed: "9 metros", proficiency: 2, passivePerception: 12 },
    attributes: { Fuerza: 17, Destreza: 14, Constitucion: 14, Inteligencia: 12, Sabiduria: 10, Carisma: 8 },
    attacks: ["Lanza +5 - 1d6 + 3 perforante (Debilitar)", "Arco corto +4 - 1d6 + 2 perforante (Molestar)"],
    resources: ["Tomar aliento - 2 usos (1d10 + 1 PG)", "Atacante salvaje - 1 vez por turno", "Resistencia al fuego"],
    inventory: [
      ["cota-malla", "Cota de malla", 1, "Equipo", "Armadura pesada. CA 16. Fuerza 13 (si no, -3 m de velocidad). Desventaja en Sigilo. 10 minutos para ponerla, 5 para quitarla.", "armor", 55, 75],
      ["lanza", "Lanza", 1, "Equipo", "1d6 perforante. Arrojadiza (alcance 6/18), versátil (1d8). Maestría: Debilitar.", "main-hand", 3, 1],
      ["arco-corto", "Arco corto", 1, "Equipo", "1d6 perforante. A dos manos, munición (alcance 24/96; flecha). Maestría: Molestar.", "two-hands", 2, 25],
      ["flecha", "Flecha", 20, "Consumible", "Municion para arco. Se venden 20 por 1 PO. Tras el combate recuperas la mitad de las usadas.", "other", 0.05, 0.05],
      ["aljaba", "Aljaba (carcaj)", 1, "Utilidad", "Estuche para llevar flechas a la espalda. Caben hasta 20 flechas.", "back", 1, 1],
      ["utiles-sanador", "Utiles de sanador", 1, "Utilidad", "10 usos. Accion de utilizar: estabilizas a una criatura a 0 PG sin prueba de Sab (Medicina).", "other", 3, 5],
      ["ropa-viajero", "Ropas de viaje", 1, "Equipo", "Prendas resistentes para viajar por distintos entornos.", "body", 4, 2],
      ["mochila", "Mochila", 1, "Utilidad", "Soporta hasta 15 kg en 30 l. Tambien sirve de alforja.", "other", 5, 2],
      ["pocion-curacion", "Pocion de curacion", 1, "Consumible", "Objeto magico. Accion adicional: la bebes o se la das a una criatura a 1,5 m. Recupera 2d4 + 2 PG.", "other", 0.5, 50],
      ["saco", "Saco", 1, "Utilidad", "Soporta hasta 15 kg en 30 l.", "other", 0.5, 0.01],
    ],
    currency: { pc: 0, pp: 0, pe: 0, po: 5, ppt: 0 },
    equipped: ["cota-malla", "lanza", "ropa-viajero"],
    recommendations: [],
    memories: ["Mato a su senor para impedir el sacrificio de su hija, pero no logro salvarla.", "Su antiguo pueblo lo persigue como traidor.", "Su unico proposito es encontrar a su hija."],
  },
  {
    id: "kolin", name: "Kolin", player: "", initials: "KO", identity: "Paladin humano",
    portrait: "portrait-kolin.svg",
    appearance: "Por completar.",
    story: "Paladin y agente de la Novena Pluma, diestra con dos cimitarras y con magia arcana aprendida por su cuenta.",
    condition: "Sin condiciones. Su CA 16 cuenta Armadura de mago (13 + Destreza); no tiene armadura en su equipo.",
    languages: ["Comun"],
    backgroundName: "Agente de la Novena Pluma",
    backgroundText: "Trasfondo propio del personaje. Por completar con el jugador.",
    traits: [
      { group: "Humano", name: "Diestro", text: "Competencia en una habilidad adicional a tu eleccion." },
      { group: "Humano", name: "Ingenioso", text: "Obtienes Inspiracion heroica al terminar un descanso largo." },
      { group: "Humano", name: "Versatil", text: "Una dote de origen adicional a tu eleccion." },
      { group: "Paladin", name: "Imponer las manos", text: "Reserva de 5 PG. Accion adicional: tocas a una criatura y le devuelves PG de la reserva. Gastar 5 PG cura el estado envenenado." },
      { group: "Paladin", name: "Lanzamiento de conjuros", text: "Carisma. CD 12, ataque de conjuro +4. 2 espacios de nivel 1. Preparados: Curar heridas y Favor divino." },
      { group: "Paladin", name: "Maestria con armas", text: "Puedes usar la maestria de 2 tipos de arma." },
      { group: "Dote", name: "Iniciado en la magia", text: "Trucos Guardia de cuchillas e Ilusion menor; conjuro Armadura de mago, gratis 1 vez por descanso largo." },
      { group: "Dote", name: "Infiltrador arcano", text: "Truco Amistad. Puedes realizar la accion Esquivar como accion adicional." },
    ],
    savingThrows: { Fuerza: -1, Destreza: 3, Constitucion: 2, Inteligencia: 1, Sabiduria: 2, Carisma: 4 },
    skills: buildSkills([3, -1, 3, 2, 1, 2, 4, 1, 5, 0, 1, 0, 0, 4, 1, 5, 0, 0], ["Conocimiento arcano", "Intimidacion", "Juego de Manos", "Persuasion", "Sigilo"]),
    combatActions: [
      { title: "Cimitarra", text: "+5 para impactar. 1d6 + 3 cortante. Ligera, sutil. Maestria Mellar: el ataque extra con arma ligera puede ser parte de la accion de Atacar en vez de accion adicional." },
      { title: "Segunda cimitarra (arma ligera)", text: "+5 para impactar. 1d6 cortante (sin sumar modificador al dano)." },
      { title: "Favor divino", text: "Accion adicional, 1 minuto: tus ataques con arma infligen 1d4 radiante extra." },
      { title: "Imponer las manos", text: "Accion adicional: cura de una reserva de 5 PG." },
    ],
    photos: [], sessionLog: [],
    stats: { level: 1, hp: 12, maxHp: 12, ac: 16, initiative: 3, speed: "9 metros", proficiency: 2, passivePerception: 10 },
    attributes: { Fuerza: 8, Destreza: 17, Constitucion: 14, Inteligencia: 12, Sabiduria: 10, Carisma: 14 },
    attacks: ["Cimitarra +5 - 1d6 + 3 cortante (Mellar)", "Segunda cimitarra +5 - 1d6 cortante"],
    resources: ["Imponer las manos - reserva de 5 PG", "Espacios de conjuro nivel 1 - 2", "Armadura de mago - 1 gratis por descanso largo", "Inspiracion heroica - tras descanso largo"],
    inventory: [
      ["cimitarra", "Cimitarra", 2, "Equipo", "1d6 cortante. Ligera, sutil. Maestría: Mellar.", "main-hand", 3, 25],
      ["herr-ladron", "Herramientas de ladron", 1, "Utilidad", "Destreza. Utilizar: forzar una cerradura (CD 15) o desarmar una trampa (CD 15).", "other", 1, 25],
      ["mochila", "Mochila", 1, "Utilidad", "Soporta hasta 15 kg en 30 l. Tambien sirve de alforja.", "other", 5, 2],
      ["bolas-metal", "Bolas de metal (bolsa)", 1, "Utilidad", "Accion de utilizar: cubren un cuadrado de 3 m a 3 m o menos de ti. Quien entre por primera vez en un turno: salvacion de Des CD 10 o cae derribado.", "other", 2, 1],
      ["campana", "Campana", 1, "Utilidad", "Accion de utilizar: suena hasta 18 m de distancia.", "other", 0, 1],
      ["vela", "Vela", 10, "Consumible", "Luz brillante 1,5 m y tenue 1,5 m mas. Dura 1 hora.", "other", 0, 0.01],
      ["palanca", "Palanqueta", 1, "Utilidad", "Ventaja en las pruebas de Fuerza en que se pueda hacer palanca.", "other", 5, 2],
      ["linterna-sorda", "Linterna sorda", 1, "Utilidad", "Quema aceite: luz brillante en 9 m y tenue 9 m mas. Accion adicional: tapada, solo luz tenue en 1,5 m. Un frasco dura 6 horas.", "other", 2, 5],
      ["aceite-frasco", "Aceite (frasco)", 7, "Consumible", "Combustible: 6 horas en lampara o linterna. Atacar: cambias un ataque por lanzarlo a 6 m (salvacion de Des); si el empapado sufre dano de fuego en 1 minuto, +5 de fuego.", "other", 1, 0.1],
      ["racion", "Raciones (1 dia)", 5, "Consumible", "Cecina, fruta seca, galletas y frutos secos para un dia.", "other", 2, 0.5],
      ["cuerda-canamo", "Cuerda (15 m)", 1, "Utilidad", "Nudo: Des (Juego de manos) CD 10. Romperla: Fue (Atletismo) CD 20. Sirve para atar a una criatura agarrada, apresada o incapacitada.", "other", 5, 1],
      ["yesquero", "Yesquero", 1, "Utilidad", "Accion adicional: prende una antorcha, lampara, linterna o vela. Cualquier otro fuego: 1 minuto.", "other", 1, 0.5],
      ["odre", "Cantimplora", 1, "Utilidad", "Caben 2 l de liquido (pesa 2,5 kg llena).", "other", 5, 0.2],
    ],
    currency: { pc: 0, pp: 0, pe: 0, po: 59, ppt: 0 },
    equipped: ["cimitarra"],
    recommendations: [],
    memories: ["Agente de la Novena Pluma."],
  },
  {
    id: "rokudan", name: "Rokūdan", player: "dotseba", initials: "RO", identity: "Bardo enano",
    portrait: "portrait-rokudan.svg",
    appearance: "Enano pelirrojo de barba trenzada, risa estruendosa y un laud siempre a mano.",
    story: "Sexto hijo de Chronodan, la excepcion ruidosa de un clan enano solemne. Prefiere las canciones de taberna a las genealogias, y la improvisacion a los planes serios.",
    condition: "Sin condiciones.",
    alignment: "Caotico neutral",
    languages: ["Comun", "Enano", "Orco"],
    backgroundName: "Hijo de Chronodan",
    backgroundText: "Crecio entre martillos y forjas en las profundidades de las montanas, pero aprendio mas de los comerciantes de los valles que de su propio clan.",
    storyLong: [
      { title: "El sexto hijo", text: "Rokūdan, sexto hijo de Chronodan, fue la excepcion ruidosa desde el dia en que aprendio a golpear dos cucharas de hierro para llevar el ritmo de las martilladas de su padre." },
      { title: "Una vida improvisada", text: "Su caracter caotico no nacio de la maldad, sino de una alergia profunda a las reglas rigidas. Para el, la vida es una melodia improvisada: una puerta cerrada es una cerradura interesante, y una sala tensa se desarma con una copla irreverente." },
    ],
    traits: [
      { group: "Enano", name: "Vision en la oscuridad", text: "Ves en la oscuridad hasta 36 metros." },
      { group: "Enano", name: "Afinidad con la piedra", text: "Accion adicional: sientes vibraciones a 18 m durante 10 minutos, si estas sobre piedra." },
      { group: "Enano", name: "Resistencia enana", text: "Resistencia al dano de veneno y ventaja en salvaciones contra el estado envenenado." },
      { group: "Enano", name: "Dureza enana", text: "+1 PG maximo por nivel (ya incluido)." },
      { group: "Bardo", name: "Inspiracion bardica", text: "Accion adicional: das un d6 a una criatura a 18 m; cuando falle una prueba de d20 puede sumarlo. 3 usos por descanso largo." },
      { group: "Bardo", name: "Lanzamiento de conjuros", text: "Carisma. CD 13, ataque de conjuro +5. 2 espacios de nivel 1. Trucos: Burla danina, Guardia de cuchillas. Preparados: Curar heridas, Detectar magia, Dormir, Zancada prodigiosa." },
      { group: "Dote", name: "Iniciado en la magia (mago)", text: "Trucos Luz y Mano de mago; conjuro Escudo, gratis 1 vez por descanso largo." },
    ],
    savingThrows: { Fuerza: -1, Destreza: 5, Constitucion: 1, Inteligencia: 0, Sabiduria: 1, Carisma: 5 },
    skills: buildSkills([3, -1, 0, 5, 0, 5, 5, 0, 3, 1, 0, 3, 1, 5, 0, 3, 1, 1], ["Engano", "Interpretacion", "Intimidacion", "Percepcion", "Persuasion"]),
    combatActions: [
      { title: "Ballesta ligera", text: "+5 para impactar. 1d8 + 3 perforante. Municion 24/96 m, a dos manos, recarga." },
      { title: "Baston", text: "+1 para impactar. 1d6 - 1 contundente (1d8 - 1 a dos manos). Usa Fuerza." },
      { title: "Martillo ligero", text: "+1 para impactar. 1d4 - 1 contundente. Arrojadizo 6/18 m. Usa Fuerza." },
      { title: "Burla danina", text: "Truco, 18 m: salvacion de Sabiduria CD 13 o 1d6 psiquico y desventaja en su siguiente ataque." },
      { title: "Inspiracion bardica", text: "Accion adicional: d6 a un aliado a 18 m. 3 usos." },
    ],
    photos: [], sessionLog: [],
    stats: { level: 1, hp: 10, maxHp: 10, ac: 15, initiative: 3, speed: "9 metros", proficiency: 2, passivePerception: 13 },
    attributes: { Fuerza: 8, Destreza: 16, Constitucion: 13, Inteligencia: 10, Sabiduria: 12, Carisma: 16 },
    attacks: ["Ballesta ligera +5 - 1d8 + 3 perforante", "Baston +1 - 1d6 - 1 contundente", "Martillo ligero +1 - 1d4 - 1 contundente"],
    resources: ["Inspiracion bardica - 3 usos (d6)", "Espacios de conjuro nivel 1 - 2", "Escudo - 1 gratis por descanso largo", "Resistencia al veneno"],
    inventory: [
      ["cuero-tachonado", "Armadura de cuero tachonado", 1, "Equipo", "Armadura ligera. CA 12 + mod. por Des. 1 minuto para ponerla o quitarla.", "armor", 13, 45],
      ["ballesta-ligera", "Ballesta ligera", 1, "Equipo", "1d8 perforante. A dos manos, munición (alcance 24/96; virote), recarga. Maestría: Ralentizar.", "two-hands", 5, 25],
      ["baston", "Baston", 1, "Equipo", "1d6 contundente. Versátil (1d8). Maestría: Derribar.", "main-hand", 4, 0.2],
      ["martillo-ligero", "Martillo ligero", 1, "Equipo", "1d4 contundente. Arrojadizo (alcance 6/18), ligero. Maestría: Mellar.", "main-hand", 2, 2],
      ["herr-soplador", "Herramientas de soplador de vidrio", 1, "Utilidad", "Inteligencia. Utilizar: saber que contuvo un objeto de vidrio en las ultimas 24 horas (CD 15). Fabricar: botella de cristal, catalejo, lupa, vial.", "other", 5, 30],
      ["aceite-frasco", "Aceite (frasco)", 3, "Consumible", "Combustible: 6 horas en lampara o linterna. Atacar: cambias un ataque por lanzarlo a 6 m (salvacion de Des); si el empapado sufre dano de fuego en 1 minuto, +5 de fuego.", "other", 1, 0.1],
      ["odre", "Cantimplora", 1, "Utilidad", "Caben 2 l de liquido (pesa 2,5 kg llena).", "other", 5, 0.2],
      ["lampara", "Lampara", 1, "Utilidad", "Quema aceite: luz brillante en 4,5 m y tenue 9 m mas. Un frasco dura 6 horas.", "other", 1, 0.5],
      ["ropa-calidad", "Ropas de calidad", 1, "Equipo", "Telas caras y detalles elaborados. Algunos eventos y lugares solo admiten gente vestida asi.", "body", 6, 15],
    ],
    currency: { pc: 0, pp: 0, pe: 0, po: 2, ppt: 0 },
    equipped: ["cuero-tachonado", "ballesta-ligera", "ropa-calidad"],
    recommendations: [],
    memories: ["Sexto hijo de Chronodan.", "Aprendio a llevar el ritmo con dos cucharas de hierro en la forja de su padre.", "Prefiere las historias de taberna a las genealogias de su clan."],
  },
  {
    id: "gromar", name: "Gromar", player: "", initials: "GR", identity: "Druida goliat",
    portrait: "portrait-gromar.svg",
    appearance: "Goliat de 2,30 metros, piel grisacea, cabello largo y oscuro, ojos verdes y marcas tribales. Usa camisa de malla elfica, escudo y un baston de madera nudosa.",
    story: "Antiguo guia de viajeros en montanas y bosques. Su conexion con la naturaleza lo volvio druida, y se hizo aventurero para conocer nuevos territorios y proteger el equilibrio natural.",
    condition: "Sin condiciones. Falta elegir el beneficio de Linaje gigante.",
    languages: ["Comun", "Gigante", "Elfico", "Druidico"],
    backgroundName: "Guia",
    backgroundText: "Guio a viajeros por regiones montanosas y bosques. Su trasfondo le da la dote Iniciado en la magia (druida).",
    storyLong: [
      { title: "El guia", text: "Anteriormente se desempenaba como guia de viajeros en regiones montanosas y bosques. Su estrecha conexion con la naturaleza le permitio desarrollar habilidades druidicas." },
      { title: "Por que viaja", text: "Decidio convertirse en aventurero para conocer nuevos territorios, comprender sus misterios y proteger el equilibrio natural." },
      { title: "Como es", text: "Tranquilo, observador, pragmatico y paciente. Cree que la naturaleza requiere equilibrio, no dominio, y entiende mejor a la naturaleza que a las personas. En combate prefiere inmovilizar y debilitar a sus enemigos." },
    ],
    traits: [
      { group: "Goliat", name: "Constitucion poderosa", text: "Ventaja en pruebas para terminar el estado agarrado. Para tu capacidad de carga cuentas como un tamano mas grande (ya aplicado)." },
      { group: "Goliat", name: "Linaje gigante", text: "Por elegir: un beneficio de tus ancestros gigantes, usable tantas veces como tu bonificador de competencia por descanso largo." },
      { group: "Goliat", name: "Forma grande", text: "Desde nivel 5." },
      { group: "Druida", name: "Druidico", text: "Conoces el idioma secreto de los druidas y puedes dejar mensajes ocultos en el." },
      { group: "Druida", name: "Orden primigenia: Guardian", text: "Competencia con armas marciales y armadura intermedia." },
      { group: "Druida", name: "Lanzamiento de conjuros", text: "Sabiduria. CD 13, ataque de conjuro +5. 2 espacios de nivel 1. Trucos: Crear llama, Latigo de espinas. Preparados: Enmaranar, Fuego feerico, Hablar con los animales, Ola atronadora." },
      { group: "Dote", name: "Iniciado en la magia (druida)", text: "Trucos Guia y Shillelagh; conjuro Palabra de curacion, gratis 1 vez por descanso largo." },
    ],
    savingThrows: { Fuerza: -1, Destreza: 2, Constitucion: 2, Inteligencia: 3, Sabiduria: 5, Carisma: 0 },
    skills: buildSkills([2, -1, 1, 0, 1, 0, 0, 1, 2, 3, 3, 5, 3, 0, 1, 4, 5, 3], ["Naturaleza", "Percepcion", "Sigilo", "Supervivencia"]),
    combatActions: [
      { title: "Baston con Shillelagh", text: "Accion adicional para activar, 1 minuto. +5 para impactar. 1d8 + 3 contundente o de fuerza." },
      { title: "Baston", text: "+1 para impactar. 1d6 - 1 contundente (1d8 - 1 a dos manos)." },
      { title: "Latigo de espinas", text: "Truco, 9 m. +5 ataque de conjuro. 1d6 perforante y atraes al objetivo 3 m hacia ti." },
      { title: "Crear llama", text: "Truco. +5 ataque de conjuro a 18 m. 1d8 fuego." },
      { title: "Enmaranar", text: "Nivel 1, concentracion. Area de 6 m: salvacion de Fuerza CD 13 o queda apresado." },
    ],
    photos: [], sessionLog: [],
    stats: { level: 1, hp: 10, maxHp: 10, ac: 18, initiative: 2, speed: "10,5 metros", proficiency: 2, passivePerception: 15 },
    attributes: { Fuerza: 8, Destreza: 14, Constitucion: 14, Inteligencia: 12, Sabiduria: 17, Carisma: 10 },
    carryMultiplier: 2,
    attacks: ["Baston con Shillelagh +5 - 1d8 + 3 contundente", "Latigo de espinas +5 - 1d6 perforante", "Crear llama +5 - 1d8 fuego"],
    resources: ["Espacios de conjuro nivel 1 - 2", "Palabra de curacion - 1 gratis por descanso largo", "Linaje gigante - 2 usos (por elegir)"],
    inventory: [
      ["baston", "Baston", 1, "Equipo", "1d6 contundente. Versátil (1d8). Maestría: Derribar.", "main-hand", 4, 0.2],
      ["malla-elfica", "Camisa de malla elfica", 1, "Equipo", "Objeto magico (armadura). Camisa de malla +1: armadura media, CA 14 + mod. por Des (max. 2). Sin desventaja en Sigilo. Se considera que tienes entrenamiento con ella aunque no lo tengas.", "armor", 20, 50],
      ["escudo", "Escudo", 1, "Equipo", "+2 a la CA. Ponerlo o quitarlo: accion de utilizar.", "shield", 6, 10],
      ["mochila", "Mochila", 1, "Utilidad", "Soporta hasta 15 kg en 30 l. Tambien sirve de alforja.", "other", 5, 2],
      ["petate", "Petate", 1, "Utilidad", "Dentro de el superas automaticamente las salvaciones contra el frio extremo.", "other", 7, 1],
      ["antorcha", "Antorcha", 10, "Consumible", "Arde 1 hora: luz brillante en 6 m y tenue 6 m mas. Puedes atacar con ella como arma sencilla: 1 de dano de fuego.", "other", 1, 0.01],
      ["racion", "Raciones (1 dia)", 10, "Consumible", "Cecina, fruta seca, galletas y frutos secos para un dia.", "other", 2, 0.5],
      ["cuerda-canamo", "Cuerda (15 m)", 1, "Utilidad", "Nudo: Des (Juego de manos) CD 10. Romperla: Fue (Atletismo) CD 20. Sirve para atar a una criatura agarrada, apresada o incapacitada.", "other", 5, 1],
      ["yesquero", "Yesquero", 1, "Utilidad", "Accion adicional: prende una antorcha, lampara, linterna o vela. Cualquier otro fuego: 1 minuto.", "other", 1, 0.5],
      ["odre", "Cantimplora", 1, "Utilidad", "Caben 2 l de liquido (pesa 2,5 kg llena).", "other", 5, 0.2],
      ["aceite-frasco", "Aceite (frasco)", 5, "Consumible", "Combustible: 6 horas en lampara o linterna. Atacar: cambias un ataque por lanzarlo a 6 m (salvacion de Des); si el empapado sufre dano de fuego en 1 minuto, +5 de fuego.", "other", 1, 0.1],
      ["utiles-sanador", "Utiles de sanador", 1, "Utilidad", "10 usos. Accion de utilizar: estabilizas a una criatura a 0 PG sin prueba de Sab (Medicina).", "other", 3, 5],
      ["espejo", "Espejo", 1, "Utilidad", "Espejito de acero: para mirar por las esquinas o reflejar la luz como senal.", "other", 0.5, 5],
      ["linterna-sorda", "Linterna sorda", 1, "Utilidad", "Quema aceite: luz brillante en 9 m y tenue 9 m mas. Accion adicional: tapada, solo luz tenue en 1,5 m. Un frasco dura 6 horas.", "other", 2, 5],
      ["abrojos", "Abrojos (bolsa)", 1, "Utilidad", "Accion de utilizar: cubren un cuadrado de 1,5 m a 1,5 m o menos de ti. Quien entre por primera vez en un turno: salvacion de Des CD 15 o 1 perforante y velocidad 0 hasta el inicio de su siguiente turno.", "other", 2, 1],
      ["bolas-metal", "Bolas de metal (bolsa)", 1, "Utilidad", "Accion de utilizar: cubren un cuadrado de 3 m a 3 m o menos de ti. Quien entre por primera vez en un turno: salvacion de Des CD 10 o cae derribado.", "other", 2, 1],
      ["red", "Red", 1, "Equipo", "Atacar: cambias un ataque por lanzarla a 4,5 m; salvacion de Des (CD 8 + Des + competencia) o queda apresado. Liberarse: accion y Fue (Atletismo) CD 10.", "main-hand", 3, 1],
      ["ropa-viajero", "Ropas de viaje", 1, "Equipo", "Prendas resistentes para viajar por distintos entornos.", "body", 4, 2],
    ],
    currency: { pc: 0, pp: 5, pe: 0, po: 4, ppt: 0 },
    equipped: ["baston", "malla-elfica", "escudo", "ropa-viajero"],
    recommendations: [],
    memories: ["Fue guia de viajeros en montanas y bosques.", "Siente especial respeto por los bosques y las montanas.", "Comprende mejor a la naturaleza que a las personas."],
  },
];

const retiredItems = {};

// Antes existia una segunda campana local (Tyranny of Dragons). Se elimino: la app usa
// una sola campana compartida. activeCampaignId queda fijo para no tocar el resto del codigo.
let activeCampaignId = "main";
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
// Los objetos agregados desde el buscador llevan un sufijo de fecha (malla-elfica-1796280624096):
// se busca su objeto base por id o por nombre para saber su ranura.
function baseItemId(item) {
  const id = item[0];
  if (SLOT_BY_ITEM[id] || LIGHT_WEAPONS.has(id)) return id;
  const stripped = id.replace(/-\d{10,}$/, "");
  if (stripped !== id && ITEM_DATABASE.some(([dbId]) => dbId === stripped)) return stripped;
  return ITEM_DATABASE.find(([, dbName]) => dbName === item[1])?.[0] || id;
}
function equipmentSlot(item, offHand) {
  if (offHand && item[0] === offHand) return "off-hand";
  const base = baseItemId(item);
  return SLOT_BY_ITEM[base] || item[5] || "other";
}
function isLightWeapon(item) { return LIGHT_WEAPONS.has(baseItemId(item)); }
// Cuantos objetos caben a la vez en una ranura (D&D: dos anillos, uno por mano).
const SLOT_CAPACITY = { ring: 2 };
const MAX_ATTUNED = 3;
function requiresAttunement(item) { return /requiere sintonizacion/i.test(item[4] || ""); }
// Equipa un objeto respetando ranuras, manos y combate con dos armas ligeras.
// Devuelve la nueva lista de equipados y que arma va en la mano secundaria.
function equipItem(equipped, inventory, item, offHand) {
  const find = (id) => inventory.find(([itemId]) => itemId === id);
  let off = offHand && equipped.includes(offHand) && offHand !== item[0] ? offHand : null;
  let slot = equipmentSlot(item);
  if (slot === "main-hand" && isLightWeapon(item)) {
    const others = equipped.map(find).filter(Boolean);
    const main = others.find((other) => equipmentSlot(other, off) === "main-hand");
    const handBusy = others.some((other) => ["off-hand", "shield", "two-hands"].includes(equipmentSlot(other, off)));
    if (main && isLightWeapon(main) && !handBusy) { slot = "off-hand"; off = item[0]; }
  }
  const conflicts = SLOT_CAPACITY[slot] ? [] : conflictingSlots(slot);
  let next = equipped.filter((id) => {
    const other = find(id);
    return id !== item[0] && (!other || !conflicts.includes(equipmentSlot(other, off)));
  });
  if (SLOT_CAPACITY[slot]) {
    const same = next.filter((id) => find(id) && equipmentSlot(find(id), off) === slot);
    while (same.length >= SLOT_CAPACITY[slot]) { const drop = same.shift(); next = next.filter((id) => id !== drop); }
  }
  next.push(item[0]);
  if (off && !next.includes(off)) off = null;
  return { equipped: next, offHand: off };
}
function itemWeight(item) { return item[6] ?? WEIGHT_BY_ITEM[item[0]] ?? 0; }
// Fuerza x 15 lb. carryMultiplier = 2 para quien cuenta como un tamano mas grande
// (Constitucion poderosa del goliat).
function carryCapacity(ch) {
  return (ch.attributes?.Fuerza || 10) * 15 * (ch.carryMultiplier || 1);
}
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
function normalizeEquipment(equipped, inventory = []) {
  let result = { equipped: [], offHand: null };
  [...new Set(equipped)].forEach((id) => {
    const item = inventory.find(([itemId]) => itemId === id);
    if (item) result = equipItem(result.equipped, inventory, item, result.offHand);
  });
  return result;
}
function fixStoredSlots(inventory) {
  // Fix any items with wrong slots saved in Firestore
  return inventory.map(item => {
    const officialSlot = SLOT_BY_ITEM[baseItemId(item)];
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
// Minusculas y sin tildes, para que "baston" encuentre "Bastón".
function foldText(value = "") { return String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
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
      const s = stock[itemId] || { qty: defaultQty, ...defaultShopPrice(dbItem[4], itemId) };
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
              ns.shopStock[shopId][itemId] = { qty: defaultQty, ...defaultShopPrice(dbItem[4], itemId) };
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
          ns.shopStock[shopId][itemId] = { qty: defaultQty, ...defaultShopPrice(dbItem[4], itemId) };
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
  // Ya no hay segunda campana: el selector queda vacio.
  const switcherEl = document.querySelector("#campaign-switcher");
  if (switcherEl) switcherEl.innerHTML = "";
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
    const capacity = carryCapacity(item);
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
    const matches = ITEM_DATABASE.filter(([,name]) => foldText(name).includes(foldText(q))).slice(0, 8);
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
    const matches = from.inventory.filter(i => foldText(i[1]).includes(foldText(q))).slice(0, 8);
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
      const capacity = carryCapacity(ch);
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
    ? `<p class="helper-copy" style="margin-bottom:14px">Subclase elegida: <strong style="color:var(--gold)">${escapeHtml(item.subclassName)}</strong> (aplica desde el nivel ${item.subclassFromLevel}).</p>`
    : "";
  const rows = (item.classProgression || []).map(lvl => {
    const isCurrent = lvl.level === currentLevel;
    const featuresHTML = (lvl.features || []).map(f => `<p><strong style="color:var(--text)">${escapeHtml(f.name)}:</strong> ${escapeHtml(f.text)}</p>`).join("");
    return `
    <div class="level-row${isCurrent ? ' is-current' : ''}">
      <div class="level-badge">${lvl.level}</div>
      <div class="level-body">
        <div class="level-meta">Competencia +${lvl.prof}${lvl.sneak ? ` · Ataque furtivo ${lvl.sneak}` : ''}${isCurrent ? ' · Nivel actual' : ''}</div>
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
      <div><p class="eyebrow">${escapeHtml(item.identity || "")} · progresion</p><h2>Clase</h2></div>
      ${levelUpBtn}
    </div>
    ${subclassNote}
    ${rows || '<p class="helper-copy">La progresion por nivel de esta clase todavia no esta cargada.</p>'}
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
        <p class="item-desc">${isEquip ? `<span class="item-slot-label">${escapeHtml(SLOT_LABELS[equipmentSlot(entry, equipped ? character()?.offHand : null)] || "Otro")}</span> · ` : ""}${escapeHtml(descConverted)}</p>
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
  const capacity = carryCapacity(item);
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
    const slot = equipmentSlot(entry, item.offHand);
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
      if (currentCharacter.offHand === item[0]) currentCharacter.offHand = null;
    } else {
      if (requiresAttunement(item)) {
        const attuned = currentCharacter.equipped.filter((id) => {
          const other = currentCharacter.inventory.find(([itemId]) => itemId === id);
          return other && requiresAttunement(other);
        });
        if (attuned.length >= MAX_ATTUNED) {
          showToast(`Ya tienes ${MAX_ATTUNED} objetos sintonizados. Quitate uno antes de equipar ${item[1]}.`);
          return;
        }
      }
      const result = equipItem(currentCharacter.equipped, currentCharacter.inventory, item, currentCharacter.offHand);
      currentCharacter.equipped = result.equipped;
      currentCharacter.offHand = result.offHand;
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
    foldText(name).includes(foldText(q)) || foldText(desc).includes(foldText(q))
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
  ITEM_DATABASE = ITEM_DATABASE_2024;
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

// Actualizacion automatica: cuando se publica una version nueva, el service worker nuevo
// toma el control y la pagina se recarga una vez sola para usarla.
if ("serviceWorker" in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });
  navigator.serviceWorker.register("./service-worker.js").then((registration) => {
    // Revisar si hay version nueva al volver a la app (celular en segundo plano) y cada 30 minutos.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") registration.update().catch(() => {});
    });
    setInterval(() => registration.update().catch(() => {}), 30 * 60 * 1000);
  });
}
