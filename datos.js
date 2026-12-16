// Única pieza que habla con Firebase: inicio de sesión, lecturas en vivo y escrituras.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, doc, collection, getDoc, getDocs, onSnapshot, query, where, orderBy, limit,
  writeBatch, serverTimestamp, Timestamp
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

export const configurado = firebaseConfig.apiKey !== 'PEGA_AQUI';
const app = configurado ? initializeApp(firebaseConfig) : null;
const auth = app && getAuth(app);
const db = app && getFirestore(app);
if (auth) auth.languageCode = 'es';

/* ---------- Sesión ---------- */
export const alCambiarSesion = (fn) => onAuthStateChanged(auth, fn);
export const entrarConGoogle = () => signInWithPopup(auth, new GoogleAuthProvider());
export const entrarConCorreo = (c, k) => signInWithEmailAndPassword(auth, c, k);
export async function crearCuenta(correo, clave) {
  const r = await createUserWithEmailAndPassword(auth, correo, clave);
  await sendEmailVerification(r.user);
}
export const reenviarVerificacion = () => sendEmailVerification(auth.currentUser);
export async function refrescarSesion() {
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return auth.currentUser;
}
export const recuperarClave = (c) => sendPasswordResetEmail(auth, c);
export const salir = () => signOut(auth);
const yo = () => auth.currentUser.email;

/** 'acreedor', 'deudor' o null. Lo deciden las reglas del servidor, no esta pantalla. */
export async function averiguarRol() {
  const ficha = await getDoc(doc(db, 'usuarios', yo()));
  if (ficha.exists() && ficha.data().rol === 'deudor') return 'deudor';
  try {
    await getDoc(doc(db, 'config', 'general'));
    return 'acreedor';
  } catch (e) {
    if (e.code === 'permission-denied') return null;
    throw e;
  }
}

/* ---------- Lecturas ---------- */
/** Convierte las marcas de tiempo de Firestore en milisegundos. */
function plano(d) {
  const o = { id: d.id };
  for (const [k, v] of Object.entries(d.data({ serverTimestamps: 'estimate' }))) {
    o[k] = v && typeof v.toMillis === 'function' ? v.toMillis() : v;
  }
  return o;
}
export const escucharConfig = (fn, mal) =>
  onSnapshot(doc(db, 'config', 'general'), (s) => fn(s.exists() ? plano(s) : null), mal);
export const escucharRobot = (fn) =>
  onSnapshot(doc(db, 'config', 'robot'), (s) => fn(s.exists() ? plano(s) : null), () => fn(null));
export const escucharPagos = (fn, mal) =>
  onSnapshot(collection(db, 'pagos'), (s) => fn(s.docs.map(plano)), mal);
export const escucharCierres = (fn, mal) =>
  onSnapshot(collection(db, 'cierres'), (s) => fn(s.docs.map(plano)), mal);

const fotos = new Map();
export async function leerFoto(id) {
  if (!fotos.has(id)) {
    const s = await getDoc(doc(db, 'comprobantes', id));
    if (!s.exists()) throw new Error('No se encontró la foto de este comprobante.');
    fotos.set(id, s.data().imagen);
  }
  return fotos.get(id);
}
export async function leerEventos(pagoId) {
  const s = await getDocs(query(collection(db, 'eventos'), where('pagoId', '==', pagoId)));
  return s.docs.map(plano).sort((a, b) => a.en - b.en);
}
export async function leerAvisos() {
  const s = await getDocs(query(collection(db, 'avisos'), orderBy('en', 'desc'), limit(15)));
  return s.docs.map(plano);
}

/* ---------- Escrituras (cada una es todo o nada) ---------- */
function ponerFoto(lote, imagen) {
  const ref = doc(collection(db, 'comprobantes'));
  lote.set(ref, { imagen, cargadoEn: serverTimestamp(), cargadoPor: yo() });
  return ref.id;
}
function ponerEvento(lote, pagoId, tipo, extra = {}) {
  lote.set(doc(collection(db, 'eventos')), { pagoId, tipo, en: serverTimestamp(), por: yo(), ...extra });
}
const resumen = (p) => ({ monto: p.monto, referencia: p.referencia, fechaPago: Timestamp.fromMillis(p.fechaPago) });

/** p: { monto, fechaPago (ms), referencia, imagen } */
export async function registrarPago(p, aprobado = false) {
  const lote = writeBatch(db);
  const ref = doc(collection(db, 'pagos'));
  const base = { ...resumen(p), comprobanteId: ponerFoto(lote, p.imagen), cargadoEn: serverTimestamp(), cargadoPor: yo() };
  if (aprobado) {
    Object.assign(base, { estado: 'APROBADO', cargadoPorAdmin: true, revisadoEn: serverTimestamp() });
    if (p.contarEnPeriodoPago) base.contarEnPeriodoPago = true;
  } else {
    base.estado = 'EN_REVISION';
  }
  lote.set(ref, base);
  ponerEvento(lote, ref.id, 'CARGA', resumen(p));
  if (aprobado) ponerEvento(lote, ref.id, 'APROBACION');
  await lote.commit();
}

export async function corregirPago(id, p) {
  const lote = writeBatch(db);
  const cambio = { ...resumen(p), estado: 'EN_REVISION', corregidoEn: serverTimestamp() };
  if (p.imagen) cambio.comprobanteId = ponerFoto(lote, p.imagen);
  lote.update(doc(db, 'pagos', id), cambio);
  ponerEvento(lote, id, 'CORRECCION', resumen(p));
  await lote.commit();
}

export async function aprobarPago(id, contarEnPeriodoPago) {
  const lote = writeBatch(db);
  lote.update(doc(db, 'pagos', id), {
    estado: 'APROBADO', comentario: '', revisadoEn: serverTimestamp(), contarEnPeriodoPago: !!contarEnPeriodoPago
  });
  ponerEvento(lote, id, 'APROBACION');
  await lote.commit();
}

export async function marcarAnomalia(id, comentario) {
  const lote = writeBatch(db);
  lote.update(doc(db, 'pagos', id), { estado: 'ANOMALIA', comentario, revisadoEn: serverTimestamp() });
  ponerEvento(lote, id, 'ANOMALIA', { comentario });
  await lote.commit();
}

/** Guarda la configuración y mantiene al día quién puede entrar como deudor. */
export async function guardarConfig(config, correoAnterior) {
  const lote = writeBatch(db);
  const { id, ...datos } = config;
  lote.set(doc(db, 'config', 'general'), datos);
  if (correoAnterior && correoAnterior !== config.correoDeudor) lote.delete(doc(db, 'usuarios', correoAnterior));
  lote.set(doc(db, 'usuarios', config.correoDeudor), { rol: 'deudor', nombre: config.nombreDeudor });
  await lote.commit();
}
export const miCorreo = yo;
