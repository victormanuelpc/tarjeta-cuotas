import * as datos from './datos.js';
const M = window.Motor;

const raiz = document.getElementById('app');
const S = { rol: null, config: undefined, pagos: null, cierres: [], robot: null, pestana: 'revisar', cortar: [], reconocer: new Set() };

/* ---------- Utilidades ---------- */
/** Crea elementos sin usar HTML suelto, así ningún texto escrito por alguien se ejecuta. */
function h(etiqueta, props, ...hijos) {
  const [tag, ...clases] = etiqueta.split('.');
  const el = document.createElement(tag || 'div');
  if (clases.length) el.className = clases.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...hijos.flat(Infinity).filter((x) => x != null && x !== false));
  return el;
}
const pintar = (...x) => raiz.replaceChildren(...x.flat().filter(Boolean));
const pesos = M.pesos;
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const NOMBRE_ESTADO = { APROBADO: 'Aprobado', EN_REVISION: 'En revisión', ANOMALIA: 'Anomalía' };
const sello = (e) => h('span.sello.' + e, null, NOMBRE_ESTADO[e]);

function avisar(texto, enlace) {
  const p = h('p', null, texto, enlace && ' ', enlace);
  document.getElementById('avisos-pantalla').append(p);
  setTimeout(() => p.remove(), enlace ? 15000 : 5000);
}

const ERRORES = {
  'auth/invalid-credential': 'El correo o la contraseña no coinciden. Si aún no tienes cuenta, usa "Crear cuenta".',
  'auth/wrong-password': 'La contraseña no es correcta.',
  'auth/user-not-found': 'No hay una cuenta con ese correo. Usa "Crear cuenta".',
  'auth/email-already-in-use': 'Ese correo ya tiene cuenta. Usa "Entrar" o "Olvidé mi contraseña".',
  'auth/weak-password': 'La contraseña debe tener al menos 6 caracteres.',
  'auth/invalid-email': 'Escribe un correo válido.',
  'auth/too-many-requests': 'Hubo muchos intentos. Espera unos minutos y vuelve a probar.',
  'auth/popup-blocked': 'El navegador bloqueó la ventana de Google. Permite las ventanas emergentes para esta página.',
  'auth/unauthorized-domain': 'Falta autorizar esta dirección en Firebase (guía, paso 2).',
  'auth/operation-not-allowed': 'Falta activar este método de acceso en Firebase (guía, paso 2).',
  'auth/network-request-failed': 'No hay conexión. Revisa tu internet e intenta de nuevo.',
  'permission-denied': 'El servidor rechazó la operación. Revisa que la fecha del pago no sea futura; si persiste, falta publicar las reglas (guía, paso 3).',
  'unavailable': 'No hay conexión con el servidor. Intenta de nuevo.'
};
const explicar = (e) => ERRORES[e.code] || e.message;

/** Ejecuta una acción bloqueando el botón para evitar envíos dobles. */
async function hacer(boton, caja, accion) {
  if (caja) caja.textContent = '';
  boton.disabled = true;
  try { await accion(); } catch (e) {
    if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return;
    console.error(e);
    if (caja) { caja.textContent = explicar(e); caja.scrollIntoView({ block: 'nearest' }); } else avisar(explicar(e));
  } finally { boton.disabled = false; }
}

function dialogo(titulo, ...contenido) {
  const d = h('dialog', { onclose: () => d.remove() },
    h('div.dialogo', null,
      h('div.cabeza', null, h('h2', null, titulo), h('button.enlace', { type: 'button', onclick: () => d.close() }, 'Cerrar')),
      contenido));
  document.body.append(d);
  d.showModal();
  return d;
}

const campo = (etiqueta, control, ayuda) =>
  h('label.campo', null, h('span', null, etiqueta), control, ayuda && h('small', null, ayuda));
const marca = (texto, control) => h('label.marca', null, control, h('span', null, texto));
const soloDigitos = (t) => Number(String(t).replace(/\D/g, ''));
function campoPesos(valor) {
  return h('input', {
    type: 'text', inputMode: 'numeric', required: true, value: valor ? pesos(valor).slice(1) : '',
    oninput: (e) => { const n = soloDigitos(e.target.value); e.target.value = n ? pesos(n).slice(1) : ''; }
  });
}
/** datetime-local siempre en hora de Colombia, aunque el celular tenga otra zona. */
const aCampoFecha = (ms) => new Date(ms - 5 * M.HORA).toISOString().slice(0, 16);
const deCampoFecha = (v) => Date.parse(v + ':00-05:00');

function enlaceWhatsApp(texto) {
  const c = String(S.config.celularDeudor || '').replace(/\D/g, '');
  return `https://wa.me/${c.length === 10 ? '57' + c : c}?text=${encodeURIComponent(texto)}`;
}
const abrirWhatsApp = (texto, rotulo) =>
  h('a', { href: enlaceWhatsApp(texto), target: '_blank', rel: 'noopener' }, rotulo);

/** Reduce la foto para que quepa en la base de datos gratuita. */
async function comprimir(archivo) {
  let img;
  try { img = await createImageBitmap(archivo); } catch {
    throw new Error('No se pudo leer esa imagen. Usa un JPG o PNG, por ejemplo una captura de pantalla.');
  }
  let lado = 1600, calidad = 0.82;
  for (let i = 0; i < 10; i++) {
    const f = Math.min(1, lado / Math.max(img.width, img.height));
    const c = h('canvas', { width: Math.round(img.width * f), height: Math.round(img.height * f) });
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', calidad);
    if (url.length < 400000) return url;
    if (calidad > 0.6) calidad -= 0.11; else lado *= 0.8;
  }
  throw new Error('La imagen es demasiado grande. Prueba con una captura de pantalla.');
}

/* ---------- Entrada ---------- */
function pantallaEntrada() {
  const correo = h('input', { type: 'email', autocomplete: 'email', required: true });
  const clave = h('input', { type: 'password', autocomplete: 'current-password', minLength: 6, required: true });
  const error = h('p.error', { role: 'alert' });
  const entrar = h('button.btn.lleno.ancho', { type: 'submit' }, 'Entrar');
  pintar(h('main.entrada', null,
    h('h1', null, 'Tarjeta de cuotas'),
    h('p', null, 'Entra con el correo que registró el administrador.'),
    h('button.btn.ancho', { type: 'button', onclick: (e) => hacer(e.target, error, datos.entrarConGoogle) }, 'Entrar con Google'),
    h('div.separador', null, 'o con contraseña'),
    h('form.formulario', { onsubmit: (e) => { e.preventDefault(); hacer(entrar, error, () => datos.entrarConCorreo(correo.value.trim(), clave.value)); } },
      campo('Correo', correo), campo('Contraseña', clave), error, entrar,
      h('div.acciones', null,
        h('button.enlace', { type: 'button', onclick: (e) => {
          if (e.target.closest('form').reportValidity()) hacer(e.target, error, () => datos.crearCuenta(correo.value.trim(), clave.value));
        } }, 'Crear cuenta'),
        h('button.enlace', { type: 'button', onclick: (e) => {
          if (correo.reportValidity()) hacer(e.target, error, async () => {
            await datos.recuperarClave(correo.value.trim());
            avisar('Si el correo tiene cuenta, te llegará un mensaje para cambiar la contraseña.');
          });
        } }, 'Olvidé mi contraseña')))));
}

function pantallaMensaje(titulo, texto, ...botones) {
  pintar(h('main.entrada', null, h('h1', null, titulo), h('p', null, texto), botones));
}

function pantallaVerificar(u) {
  const error = h('p.error', { role: 'alert' });
  pantallaMensaje('Confirma tu correo',
    `Enviamos un enlace a ${u.email}. Ábrelo y luego vuelve aquí. Si no lo ves, revisa el correo no deseado.`, error,
    h('button.btn.lleno', { onclick: (e) => hacer(e.target, error, async () => {
      const x = await datos.refrescarSesion();
      if (!x.emailVerified) throw new Error('Todavía no aparece confirmado. Abre el enlace del correo e intenta otra vez.');
      iniciar(x);
    }) }, 'Ya lo confirmé'),
    h('button.btn', { onclick: (e) => hacer(e.target, error, async () => { await datos.reenviarVerificacion(); avisar('Enlace reenviado.'); }) }, 'Reenviar enlace'),
    h('button.enlace', { onclick: datos.salir }, 'Usar otro correo'));
}

/* ---------- Arranque ---------- */
async function iniciar(u) {
  S.cortar.forEach((f) => f());
  Object.assign(S, { cortar: [], config: undefined, pagos: null, cierres: [], robot: null, rol: null });
  document.querySelectorAll('dialog').forEach((d) => d.close());
  if (!u) return pantallaEntrada();
  if (!u.emailVerified) return pantallaVerificar(u);
  try { S.rol = await datos.averiguarRol(); } catch (e) {
    return pantallaMensaje('No se pudo abrir', explicar(e), h('button.btn.lleno', { onclick: () => iniciar(u) }, 'Intentar de nuevo'));
  }
  if (!S.rol) {
    return pantallaMensaje('Este correo no tiene acceso',
      `${u.email} no está registrado en esta tarjeta. Entra con el correo correcto o pídele al administrador que lo revise.`,
      h('button.btn.lleno', { onclick: datos.salir }, 'Usar otro correo'));
  }
  const mal = (e) => pantallaMensaje('Se perdió la conexión', explicar(e), h('button.btn.lleno', { onclick: () => location.reload() }, 'Recargar'));
  S.cortar = [
    datos.escucharConfig((c) => { S.config = c; mostrar(true); }, mal),
    datos.escucharPagos((p) => { S.pagos = p; mostrar(); }, mal),
    datos.escucharCierres((c) => { S.cierres = c; mostrar(); }, mal),
    datos.escucharRobot((r) => { S.robot = r; const z = document.getElementById('estado-robot'); if (z) z.replaceWith(estadoRobot()); })
  ];
}

function mostrar(cambioConfig) {
  if (S.config === undefined || S.pagos === null) return;
  if (S.config === null) {
    if (S.rol === 'acreedor') { if (!document.getElementById('puesta')) pantallaPuestaEnMarcha(); } else pantallaMensaje('Aún no hay datos', 'El administrador todavía no ha iniciado la tarjeta.');
    return;
  }
  // No se redibuja el formulario de configuración mientras lo están llenando.
  if (S.pestana === 'config' && !cambioConfig && document.getElementById('form-config')) { pintarContador(); return; }
  S.e = M.calcular(S.config, S.pagos, Date.now());
  if (S.rol === 'deudor') pantallaDeudor(); else pantallaAcreedor();
}
setInterval(() => { if (S.e && !document.querySelector('dialog')) mostrar(); }, 60000);

/* ---------- Piezas compartidas ---------- */
const barra = (texto) => h('header.barra', null, h('div', null, h('strong', null, texto),
  h('button.enlace', { onclick: datos.salir }, 'Salir')));

function piezaTarjeta() {
  const { e, config: c } = S;
  const pagadas = Math.floor(e.totalAbonado / c.cuota);
  const revision = Math.min(e.cuotasRestantes, Math.floor(e.enRevision / c.cuota));
  const total = pagadas + e.cuotasRestantes;
  const base = Math.ceil(c.deudaInicial / c.cuota);
  const casillas = Array.from({ length: total }, (_, i) => {
    const n = i + 1;
    const clase = n <= pagadas ? 'pagada' : n <= pagadas + revision ? 'revision'
      : n === pagadas + revision + 1 ? 'sigue' : n > base ? 'recargo' : '';
    const dice = { pagada: 'pagada', revision: 'en revisión', sigue: 'la que sigue', recargo: 'agregada por penalización', '': 'pendiente' }[clase];
    return h('li' + (clase && '.' + clase), { title: `Cuota ${n}: ${dice}`, 'aria-label': `Cuota ${n}, ${dice}` }, n);
  });
  return h('section.tarjeta', { 'aria-label': 'Tarjeta de cuotas' },
    h('div.tarjeta-arriba', null,
      h('div.saldo', null,
        h('p', null, S.rol === 'deudor' ? 'Tu saldo actual' : `Saldo actual de ${c.nombreDeudor}`),
        h('p.cifra', null, pesos(e.saldo)),
        h('p.nota', null, e.saldo === 0 ? (e.aFavor ? `Deuda saldada, con ${pesos(e.aFavor)} a favor.` : 'Deuda saldada.')
          : e.enRevision ? `Hay ${pesos(e.enRevision)} en revisión. Se descuentan cuando ${c.nombreAcreedor} los apruebe.`
            : `De una deuda inicial de ${pesos(c.deudaInicial)}${e.totalPenalizado ? ` más ${pesos(e.totalPenalizado)} de penalizaciones` : ''}.`)),
      h('dl.datos', null,
        h('div', null, h('dt', null, 'Total abonado'), h('dd', null, pesos(e.totalAbonado))),
        h('div', null, h('dt', null, 'Cuotas restantes'), h('dd', null, String(e.cuotasRestantes))),
        h('div', null, h('dt', null, 'Termina hacia el'), h('dd', null, e.fechaFinal ? M.fechaCorta(e.fechaFinal) : 'Ya terminó')),
        h('div', null, h('dt', null, 'Última cuota'), h('dd', null, pesos(e.ultimaCuota))))),
    h('ol.casillas', null, casillas),
    h('div.leyenda', null,
      h('span', null, h('i.l-pagada'), 'Pagada'),
      revision > 0 && h('span', null, h('i.l-revision'), 'En revisión'),
      e.saldo > 0 && h('span', null, h('i.l-sigue'), 'La que sigue'),
      total > base && h('span', null, h('i.l-recargo'), 'Agregada por penalización')),
    h('dl.partes', null,
      h('div', null, h('dt', null, 'Acreedor'), h('dd', null, c.nombreCompletoAcreedor || c.nombreAcreedor)),
      h('div', null, h('dt', null, 'Deudor'), h('dd', null, c.nombreCompletoDeudor || c.nombreDeudor))));
}

function piezaPeriodo(...botones) {
  const { e, config: c } = S, p = e.periodo;
  const alDia = p.montoFaltante === 0;
  const cierra = p.diasParaCierre === 0 ? 'hoy a las 11:59 p. m.' : p.diasParaCierre === 1 ? 'mañana' : `en ${p.diasParaCierre} días`;
  const hoy = M.inicioDia(Date.now());
  return h('section.periodo' + (alDia ? '' : p.diasParaCierre <= 3 ? '.urgente' : '.debe'), null,
    h('h2', null, `Periodo ${p.numero}: del ${M.fechaCorta(p.inicio)} al ${M.fechaCorta(p.fin)}`),
    h('p.frase', null, e.saldo === 0 ? 'No quedan cuotas por pagar.'
      : alDia ? `Las ${p.cuotasExigidas} cuotas de este periodo están cubiertas${e.enRevision ? ', contando lo que está en revisión' : ''}. El periodo cierra ${cierra}.`
        : `Pagadas ${p.cuotasPagadas} de ${p.cuotasExigidas} cuotas. ${p.cuotasFaltantes === 1 ? 'Falta' : 'Faltan'} ${plural(p.cuotasFaltantes, 'cuota', 'cuotas')} (${pesos(p.montoFaltante)}) y el periodo cierra ${cierra}.`),
    p.cuotasExigidas > 0 && h('ul.lunes', null, p.lunes.slice(0, p.cuotasExigidas).map((l, i) => {
      const paga = p.pagado >= Math.min(c.cuota * (i + 1), p.montoExigido);
      const estado = paga ? 'Cubierta' : l < hoy ? 'Atrasada' : l === hoy ? 'Vence hoy' : 'Por vencer';
      return h('li' + (paga ? '.pagada' : l < hoy ? '.vencida' : ''), null, 'Lun ' + M.fechaCorta(l).replace(/ \d{4}$/, ''), h('span', null, estado));
    })),
    !alDia && h('p.nota', null, `Si el periodo cerrara así, el saldo pasaría de ${pesos(e.saldoProvisional)} a ${pesos(e.siCierraHoy)} (${String(e.porcentaje).replace('.', ',')} %). El pago y la carga del comprobante deben hacerse antes del cierre.`),
    botones.length > 0 && h('div.acciones', null, botones));
}

function piezaHistorial() {
  const { e } = S;
  const guardado = Object.fromEntries(S.cierres.map((c) => [c.id, c]));
  const filas = [
    ...e.pagos.map((p) => ({ t: p.fechaPago, el: filaPago(p) })),
    ...e.cierres.map((c) => ({ t: c.fin, el: filaCierre(c, guardado[c.id]) }))
  ].sort((a, b) => b.t - a.t);
  return h('section.seccion', null, h('h2', null, 'Pagos y cierres'),
    filas.length ? h('ul.lista', null, filas.map((f) => h('li', null, f.el)))
      : h('p.vacio', null, 'Todavía no hay pagos. El primero aparecerá aquí.'));
}
function filaPago(p) {
  return h('button.fila', { type: 'button', onclick: () => verPago(p) },
    h('strong', null, pesos(p.monto)), h('span', null, sello(p.estado)),
    h('small', null, `${M.fechaHora(p.fechaPago)}, ref. ${p.referencia}`),
    h('small', null, p.numero ? `Quedan ${p.restantes}` : 'Ver detalle'));
}
function filaCierre(c, g) {
  return h('div.fila', null,
    h('strong', null, `Cierre del periodo ${c.numero}`),
    c.penalizacion ? h('strong.resta', null, '+' + pesos(c.penalizacion)) : h('span', null, 'Sin penalización'),
    h('small', null, c.penalizacion
      ? `Faltaron ${plural(c.cuotasFaltantes, 'cuota', 'cuotas')}. Saldo: ${pesos(c.saldoAntes)} a ${pesos(c.saldoDespues)} (${String(c.porcentaje).replace('.', ',')} %).`
      : `${c.cuotasExigidas} cuotas cubiertas. Saldo: ${pesos(c.saldoDespues)}.`,
    c.provisional && ' Provisional: hay un comprobante en revisión.',
    g && g.recalculadoEn && ` Recalculado el ${M.fechaCorta(g.recalculadoEn)}.`),
    h('small', null, M.fechaCorta(c.fin)));
}

function cajaFoto(id) {
  const caja = h('div.foto', null, h('p', null, 'Cargando foto…'));
  datos.leerFoto(id).then((src) => caja.replaceChildren(
    h('a', { href: '#', title: 'Ampliar', onclick: (ev) => { ev.preventDefault(); dialogo('Comprobante', h('div.foto', { style: 'max-height:none' }, h('img', { src, alt: 'Foto del comprobante' }))); } },
      h('img', { src, alt: 'Foto del comprobante' }))),
  (e) => caja.replaceChildren(h('p', null, explicar(e))));
  return caja;
}

const TITULO_EVENTO = { CARGA: 'Comprobante cargado', CORRECCION: 'Corrección enviada', APROBACION: 'Aprobado', ANOMALIA: 'Marcado como anomalía' };
function verPago(p) {
  const tiempo = h('ol.linea-tiempo', null, h('li', null, 'Cargando…'));
  datos.leerEventos(p.id).then((ev) => tiempo.replaceChildren(
    h('li', null, 'Pago realizado', h('small', null, `${M.fechaHora(p.fechaPago)} (declarado)`)),
    ...ev.map((x) => h('li', null, TITULO_EVENTO[x.tipo], h('small', null, M.fechaHora(x.en), x.comentario && `: ${x.comentario}`)))),
  (e) => tiempo.replaceChildren(h('li', null, explicar(e))));
  const d = dialogo(pesos(p.monto),
    h('div.acciones', null, sello(p.estado)),
    p.estado === 'ANOMALIA' && h('p.error', null, p.comentario),
    h('dl.ficha', null,
      h('dt', null, 'Referencia'), h('dd', null, p.referencia),
      h('dt', null, 'Periodo'), h('dd', null, String(p.periodoNumero)),
      p.codigo && [h('dt', null, 'Código'), h('dd', null, p.codigo)]),
    h('h2', null, 'Fechas registradas'), tiempo,
    cajaFoto(p.comprobanteId),
    h('div.acciones', null,
      h('button.btn', { onclick: (ev) => hacer(ev.target, null, async () => {
        h('a', { href: await datos.leerFoto(p.comprobanteId), download: (p.codigo || 'comprobante_' + p.referencia.replace(/[^\w-]/g, '')) + '.jpeg' }).click();
      }) }, 'Descargar foto'),
      S.rol === 'deudor' && p.estado === 'ANOMALIA' && h('button.btn.lleno', { onclick: () => { d.close(); formularioPago(p); } }, 'Corregir pago'),
      S.rol === 'acreedor' && p.estado === 'APROBADO' && h('button.btn.malo', { onclick: () => { d.close(); pedirAnomalia(p); } }, 'Marcar anomalía'),
      S.rol === 'acreedor' && p.estado === 'ANOMALIA' && h('button.btn', { onclick: (ev) => hacer(ev.target, null, async () => { await datos.aprobarPago(p.id, p.contarEnPeriodoPago); d.close(); avisar('Pago aprobado.'); }) }, 'Aprobar de todos modos')));
}

/* ---------- Formulario de pago: el deudor sube o corrige; el acreedor registra ---------- */
function camposPago(previo) {
  const { e, config: c } = S;
  const sugerido = previo ? previo.monto : e ? Math.min(c.cuota, e.saldo) : 50000;
  const foto = h('input', { type: 'file', accept: 'image/*', required: !previo });
  const vista = h('img.vista-previa.oculto', { alt: 'Vista previa' });
  foto.onchange = () => {
    if (vista.src) URL.revokeObjectURL(vista.src);
    vista.classList.toggle('oculto', !foto.files[0]);
    if (foto.files[0]) vista.src = URL.createObjectURL(foto.files[0]);
  };
  const fecha = h('input', { type: 'datetime-local', required: true, value: previo ? aCampoFecha(previo.fechaPago) : '' });
  const ref = h('input', { type: 'text', required: true, maxLength: 40, autocapitalize: 'characters', value: previo ? previo.referencia : '' });
  const monto = campoPesos(sugerido);
  return {
    foto, monto,
    els: [campo('Foto del comprobante', foto, previo ? 'Deja este campo vacío para conservar la foto actual.' : 'Una captura de pantalla sirve.'), vista,
      h('div.dupla', null, campo('Fecha y hora del pago', fecha, 'La que aparece en el comprobante.'), campo('Referencia', ref)),
      campo('Monto en pesos', monto)],
    async leer() {
      const p = { monto: soloDigitos(monto.value), fechaPago: deCampoFecha(fecha.value), referencia: ref.value.trim().toUpperCase() };
      if (!p.monto) throw new Error('Escribe el monto del pago.');
      if (!(p.fechaPago <= Date.now())) throw new Error('La fecha del pago no puede ser futura.');
      if (S.config && p.fechaPago < M.desdeId(S.config.fechaInicio)) throw new Error(`La fecha del pago no puede ser anterior al ${M.fechaCorta(M.desdeId(S.config.fechaInicio))}.`);
      const igual = (S.pagos || []).find((x) => x.referencia === p.referencia && x.id !== (previo && previo.id));
      if (igual) throw new Error(igual.estado === 'ANOMALIA'
        ? 'Esa referencia ya existe con una anomalía. Ábrela en el historial y usa "Corregir pago".'
        : `La referencia ${p.referencia} ya está registrada el ${M.fechaCorta(igual.fechaPago)}.`);
      if (foto.files[0]) p.imagen = await comprimir(foto.files[0]);
      return p;
    }
  };
}

function formularioPago(previo) {
  const { e, config: c } = S;
  const admin = S.rol === 'acreedor';
  const f = camposPago(previo);
  const error = h('p.error', { role: 'alert' });
  const rotulo = previo ? 'Enviar corrección' : admin ? 'Registrar pago aprobado' : 'Enviar comprobante';
  const enviar = h('button.btn.lleno.ancho', { type: 'submit' }, rotulo);
  const reconocer = h('input', { type: 'checkbox' });
  const rapido = (texto, n) => h('button.btn', { type: 'button', onclick: () => { f.monto.value = pesos(n).slice(1); } }, texto);
  const d = dialogo(previo ? 'Corregir pago' : admin ? 'Registrar un pago' : 'Subir comprobante',
    previo && h('p.error', null, `${c.nombreAcreedor} comentó: ${previo.comentario}`),
    h('form.formulario', { onsubmit: (ev) => {
      ev.preventDefault();
      hacer(enviar, error, async () => {
        const p = await f.leer();
        if (admin) p.contarEnPeriodoPago = reconocer.checked;
        if (previo) await datos.corregirPago(previo.id, p); else await datos.registrarPago(p, admin);
        d.close();
        avisar(admin ? 'Pago registrado.' : `Enviado. ${c.nombreAcreedor} recibirá un aviso para revisarlo.`);
      });
    } }, f.els,
    !previo && h('div.acciones', null,
      rapido('Una cuota', Math.min(c.cuota, e.saldo)),
      e.periodo.montoFaltante > c.cuota && rapido(`Ponerse al día: ${pesos(e.periodo.montoFaltante)}`, e.periodo.montoFaltante)),
    admin && marca('Contarlo en el periodo en que se hizo el pago, aunque ya haya cerrado', reconocer),
    error, enviar));
}

/* ---------- Pantalla del deudor ---------- */
function pantallaDeudor() {
  const { e, config: c } = S;
  const malos = e.pagos.filter((p) => p.estado === 'ANOMALIA');
  pintar(barra('Tarjeta de cuotas'),
    h('main.pagina', null,
      malos.map((p) => h('section.error', null,
        h('p', null, h('strong', null, `Hay una anomalía en tu pago de ${pesos(p.monto)} del ${M.fechaCorta(p.fechaPago)}. `), p.comentario),
        h('button.enlace', { onclick: () => formularioPago(p) }, 'Corregir pago'))),
      piezaPeriodo(e.saldo > 0 && h('button.btn.lleno', { onclick: () => formularioPago() }, 'Subir comprobante')),
      piezaTarjeta(), piezaHistorial()));
}

/* ---------- Pantallas del acreedor ---------- */
const pendientes = () => S.pagos.filter((p) => p.estado === 'EN_REVISION').length;
const rotuloRevisar = () => ['Por revisar', pendientes() > 0 && [' ', h('b', null, String(pendientes()))]].flat();
function pintarContador() {
  const b = document.getElementById('p-revisar');
  if (b) b.replaceChildren(...rotuloRevisar().filter(Boolean));
}
function pantallaAcreedor() {
  const boton = (id, ...texto) => h('button', {
    id: 'p-' + id, 'aria-current': S.pestana === id ? 'page' : null, onclick: () => { S.pestana = id; mostrar(true); }
  }, texto);
  const vistas = { revisar: vistaRevisar, deuda: vistaDeuda, config: vistaConfig };
  pintar(barra('Tarjeta de cuotas'),
    h('nav.pestanas', { 'aria-label': 'Secciones' }, h('div', null, boton('revisar', rotuloRevisar()), boton('deuda', 'La deuda'), boton('config', 'Configuración'))),
    h('main.pagina', null, vistas[S.pestana]()));
}

function vistaRevisar() {
  const lista = S.e.pagos.filter((p) => p.estado === 'EN_REVISION').sort((a, b) => a.cargadoEn - b.cargadoEn);
  return [h('section.seccion', null, h('h2', null, 'Comprobantes por revisar'),
    lista.length ? h('div', null, lista.map(reciboPorRevisar))
      : h('p.vacio', null, `No hay comprobantes pendientes. Cuando ${S.config.nombreDeudor} suba uno, aparecerá aquí y te llegará un correo.`)),
  piezaPeriodo(...botonesAcreedor())];
}
const botonesAcreedor = () => [
  h('button.btn', { onclick: () => formularioPago() }, 'Registrar un pago'),
  h('button.btn', { onclick: escribirWhatsApp }, 'Escribir por WhatsApp')];
const vistaDeuda = () => [piezaTarjeta(), piezaPeriodo(...botonesAcreedor()), piezaHistorial()];

function reciboPorRevisar(p) {
  const carga = M.periodoDe(p.cargadoEn), pagoEn = M.periodoDe(p.fechaPago);
  const tarde = carga.id !== pagoEn.id;
  // Se recuerda la marca: la pantalla se redibuja sola cada minuto.
  const reconocer = h('input', { type: 'checkbox', checked: S.reconocer.has(p.id),
    onchange: () => (reconocer.checked ? S.reconocer.add(p.id) : S.reconocer.delete(p.id)) });
  const repetida = S.pagos.some((x) => x.id !== p.id && x.referencia === p.referencia);
  return h('article.recibo', null, cajaFoto(p.comprobanteId),
    h('div.lado', null,
      h('p.cifra', null, pesos(p.monto)),
      h('dl.ficha', null,
        h('dt', null, 'Referencia'), h('dd', null, p.referencia),
        h('dt', null, 'Fecha del pago'), h('dd', null, M.fechaHora(p.fechaPago)),
        h('dt', null, 'Fecha de carga'), h('dd', null, M.fechaHora(p.cargadoEn)),
        p.corregidoEn && [h('dt', null, 'Corregido'), h('dd', null, M.fechaHora(p.corregidoEn))],
        h('dt', null, 'Cuenta para'), h('dd', null, `Periodo ${p.periodoNumero}`)),
      p.comentario && h('p.alerta', null, `Tu comentario anterior: ${p.comentario}`),
      repetida && h('p.alerta', null, 'Esta referencia ya aparece en otro pago. Revisa que no sea el mismo comprobante.'),
      tarde && h('div.alerta', null, marca(
        `Pagó antes del cierre del ${M.fechaCorta(pagoEn.fin)}, pero cargó el comprobante después. Contarlo en el periodo en que pagó.`, reconocer)),
      h('div.acciones', null,
        h('button.btn.lleno', { onclick: (ev) => hacer(ev.target, null, async () => {
          await datos.aprobarPago(p.id, tarde ? reconocer.checked : p.contarEnPeriodoPago);
          avisarDecision({ ...p, estado: 'APROBADO' }, 'aprobado', 'Pago aprobado.');
        }) }, 'Aprobar'),
        h('button.btn.malo', { onclick: () => pedirAnomalia(p) }, 'Anomalía'))));
}
function avisarDecision(p, tipo, texto) {
  const e = M.calcular(S.config, S.pagos.map((x) => (x.id === p.id ? { ...x, ...p } : x)), Date.now());
  avisar(texto, abrirWhatsApp(M.mensaje(tipo, S.config, e, p).texto, 'Avisarle por WhatsApp'));
}

function pedirAnomalia(p) {
  const texto = h('textarea', { rows: 3, required: true, maxLength: 300 });
  const error = h('p.error', { role: 'alert' });
  const enviar = h('button.btn.malo.ancho', { type: 'submit' }, 'Marcar anomalía');
  const cerrado = M.periodoDe(p.cargadoEn).fin < Date.now();
  const d = dialogo(`Anomalía en el pago de ${pesos(p.monto)}`,
    h('form.formulario', { onsubmit: (ev) => { ev.preventDefault(); hacer(enviar, error, async () => {
      const comentario = texto.value.trim();
      if (!comentario) throw new Error('Escribe qué debe corregir.');
      await datos.marcarAnomalia(p.id, comentario);
      d.close();
      avisarDecision({ ...p, estado: 'ANOMALIA', comentario }, 'anomalia', 'Anomalía registrada.');
    }); } },
    campo(`¿Qué debe corregir ${S.config.nombreDeudor}?`, texto, 'Por ejemplo: "La foto está cortada y no se ve la referencia".'),
    cerrado && h('p.alerta', null, 'El periodo de este pago ya cerró. Si sin él quedan cuotas pendientes, se aplicará la penalización.'),
    error, enviar));
}

function escribirWhatsApp() {
  const { e, config: c } = S, hoy = M.inicioDia(Date.now());
  let lunes = hoy; while (M.partes(lunes).semana !== 1) lunes += M.DIA;
  const opciones = [['Ánimo para la próxima cuota', M.mensaje('domingo', c, e, lunes)], ['Hoy vence la cuota', M.mensaje('lunes', c, e, lunes)]];
  if (e.periodo.montoFaltante > 0) opciones.push(['Alerta de cierre del periodo', M.mensaje('cierre', c, e)]);
  const texto = h('textarea', { rows: 8, value: opciones[0][1].texto });
  const elegir = h('select', { onchange: () => { texto.value = opciones[elegir.value][1].texto; } }, opciones.map(([t], i) => h('option', { value: String(i) }, t)));
  dialogo('Escribir por WhatsApp', h('div.formulario', null, campo('Mensaje', elegir), campo('Texto', texto, 'Puedes cambiarlo antes de abrir el chat.'),
    h('button.btn.lleno', { onclick: () => window.open(enlaceWhatsApp(texto.value), '_blank', 'noopener') }, 'Abrir WhatsApp')));
}

function camposContacto(c) {
  const completo = h('input', { type: 'text', required: true, maxLength: 80, value: c.nombreCompletoDeudor || c.nombreDeudor || '' });
  const nombre = h('input', { type: 'text', required: true, maxLength: 40, value: c.nombreDeudor || '' });
  const correo = h('input', { type: 'email', required: true, value: c.correoDeudor || '' });
  const cel = h('input', { type: 'tel', required: true, value: c.celularDeudor || '' });
  return {
    els: [h('div.dupla', null, campo('Nombre completo', completo), campo('Nombre en los mensajes', nombre)), h('div.dupla', null,
      campo('Correo', correo, 'Con este correo entra a la aplicación.'), campo('Celular', cel, 'Con indicativo, por ejemplo +57 300 1234567.'))],
    leer() {
      const r = { nombreCompletoDeudor: completo.value.trim(), nombreDeudor: nombre.value.trim(), correoDeudor: correo.value.trim().toLowerCase(), celularDeudor: cel.value.trim() };
      if (r.correoDeudor === datos.miCorreo()) throw new Error('El correo del deudor debe ser distinto del tuyo.');
      if (r.celularDeudor.replace(/\D/g, '').length < 10) throw new Error('Revisa el celular: faltan dígitos.');
      return r;
    }
  };
}

function camposAcreedor(c) {
  const completo = h('input', { type: 'text', required: true, maxLength: 80, value: c.nombreCompletoAcreedor || c.nombreAcreedor || '' });
  const nombre = h('input', { type: 'text', required: true, maxLength: 40, value: c.nombreAcreedor || '' });
  return {
    els: h('div.dupla', null, campo('Tu nombre completo', completo), campo('Tu nombre en los mensajes', nombre)),
    leer: () => ({ nombreCompletoAcreedor: completo.value.trim(), nombreAcreedor: nombre.value.trim() })
  };
}

function estadoRobot() {
  const r = S.robot && S.robot.ultimaEjecucion, min = r ? Math.round((Date.now() - r) / 60000) : null;
  return h('div', { id: 'estado-robot' },
      h('p' + (min === null || min > 60 ? '.error' : ''), null, min === null ? 'Aún no se ha ejecutado. Completa el paso 6 de la guía.'
        : min > 60 ? `La última ejecución fue el ${M.fechaHora(r)}. Debería correr cada 10 minutos: revisa Apps Script.`
          : `Funcionando. Última ejecución: ${min < 1 ? 'hace un momento' : `hace ${plural(min, 'minuto', 'minutos')}`}.`),
      r && h('p', null, S.robot.ultimoRespaldo ? `Último respaldo en tu Google Drive: ${M.fechaHora(S.robot.ultimoRespaldo)}.` : 'Todavía no hay respaldo en Google Drive.'));
}

function vistaConfig() {
  const c = S.config;
  const contacto = camposContacto(c), acreedor = camposAcreedor(c);
  const tasa = h('input', { type: 'number', min: 0, max: 10, step: 0.01, required: true, value: String(S.e.porcentaje) });
  const canal = (k) => h('input', { type: 'checkbox', checked: !!(c.canales && c.canales[k]) });
  const canales = { correo: canal('correo'), whatsapp: canal('whatsapp'), sms: canal('sms') };
  const error = h('p.error', { role: 'alert' });
  const guardar = h('button.btn.lleno', { type: 'submit' }, 'Guardar cambios');
  const avisos = h('ul.lista', null, h('li', null, h('div.fila', null, 'Cargando…')));
  datos.leerAvisos().then((l) => avisos.replaceChildren(...(l.length ? l : [null]).map((a) => h('li', null, a
    ? h('div.fila', null, h('span', null, a.asunto), h('span', null, a.ok ? 'Enviado' : 'Falló'),
      h('small', null, `${M.fechaHora(a.en)}, ${a.canal}${a.ok ? '' : ': ' + a.error}`))
    : h('div.fila', null, 'Todavía no se han enviado avisos.')))), (e) => avisos.replaceChildren(h('li', null, h('div.fila', null, explicar(e)))));
  return [
    h('form.hoja.formulario', { id: 'form-config', onsubmit: (ev) => { ev.preventDefault(); hacer(guardar, error, async () => {
      const nuevo = { ...c, ...acreedor.leer(), ...contacto.leer(), canales: Object.fromEntries(Object.entries(canales).map(([k, x]) => [k, x.checked])) };
      const pct = Number(tasa.value);
      if (pct !== S.e.porcentaje) nuevo.tasas = [...c.tasas, { desde: Date.now(), porcentaje: pct }];
      await datos.guardarConfig(nuevo, c.correoDeudor);
      avisar('Cambios guardados.');
    }); } },
    h('fieldset', null, h('legend', null, `Datos de ${c.nombreDeudor}`), contacto.els),
    h('fieldset', null, h('legend', null, 'Tus datos'), acreedor.els),
    h('fieldset', null, h('legend', null, 'Penalización'),
      campo('Porcentaje sobre el saldo', tasa, 'Se aplica desde el próximo cierre. Los cierres anteriores no cambian.')),
    h('fieldset', null, h('legend', null, `Avisos automáticos a ${c.nombreDeudor}`),
      marca('Correo (gratis)', canales.correo), marca('WhatsApp automático (requiere cuenta de Meta, guía)', canales.whatsapp), marca('SMS (requiere cuenta de Twilio, guía)', canales.sms)),
    error, guardar),
    h('section.seccion', null, h('h2', null, 'Cierre y avisos automáticos'),
      estadoRobot(), avisos)];
}

/* ---------- Primera vez ---------- */
function pantallaPuestaEnMarcha() {
  const acreedor = camposAcreedor({}), contacto = camposContacto({});
  const deuda = campoPesos(3500000), cuota = campoPesos(50000);
  const inicio = h('input', { type: 'date', required: true, value: '2026-12-14' });
  const tasa = h('input', { type: 'number', min: 0, max: 10, step: 0.01, required: true, value: '2.5' });
  const hayPago = h('input', { type: 'checkbox', checked: true });
  const f = camposPago();
  const bloque = h('fieldset', null, f.els);
  hayPago.onchange = () => { bloque.disabled = !hayPago.checked; bloque.classList.toggle('oculto', !hayPago.checked); };
  const error = h('p.error', { role: 'alert' });
  const enviar = h('button.btn.lleno.ancho', { type: 'submit' }, 'Iniciar la tarjeta');
  pintar(barra('Puesta en marcha'), h('main.pagina', { id: 'puesta' },
    h('form.hoja.formulario', { onsubmit: (ev) => { ev.preventDefault(); hacer(enviar, error, async () => {
      const c = {
        ...acreedor.leer(), ...contacto.leer(), correoAcreedor: datos.miCorreo(),
        deudaInicial: soloDigitos(deuda.value), cuota: soloDigitos(cuota.value), fechaInicio: inicio.value,
        tasas: [{ desde: 0, porcentaje: Number(tasa.value) }], canales: { correo: true, whatsapp: false, sms: false },
        urlApp: location.origin + location.pathname
      };
      const ini = M.desdeId(c.fechaInicio);
      if (M.partes(ini).semana !== 1) throw new Error('La primera cuota debe ser un lunes.');
      if (!c.deudaInicial || !c.cuota) throw new Error('Escribe la deuda y la cuota.');
      let p = null;
      if (hayPago.checked) {
        p = await f.leer();
        if (p.fechaPago < ini) throw new Error('El primer pago no puede ser anterior a la primera cuota.');
        await datos.registrarPago(p, true);
        hayPago.checked = false; hayPago.onchange();   // si algo falla después, no se repite
      }
      await datos.guardarConfig(c);
      avisar('Tarjeta iniciada.');
    }); } },
    h('p', null, 'Completa estos datos una sola vez. La deuda, la cuota y la fecha de inicio no se podrán cambiar después.'),
    h('fieldset', null, h('legend', null, 'Acuerdo'),
      acreedor.els,
      h('div.dupla', null, campo('Deuda inicial', deuda), campo('Cuota de cada lunes', cuota), campo('Primera cuota', inicio), campo('Penalización (%)', tasa))),
    h('fieldset', null, h('legend', null, 'Quien debe'), contacto.els),
    h('fieldset', null, h('legend', null, 'Primer pago'), marca('Ya se hizo el primer pago', hayPago), bloque),
    error, enviar)));
}

/* ---------- Encender ---------- */
if (!datos.configurado) {
  pantallaMensaje('Falta conectar Firebase', 'Abre el archivo firebase-config.js y pega los datos de tu proyecto (guía, paso 4).');
} else {
  datos.alCambiarSesion((u) => { iniciar(u); });
}
