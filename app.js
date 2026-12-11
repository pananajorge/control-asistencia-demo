'use strict';
// Punto Express — Control de Asistencia (demostración).
// La lógica de geo/jornada es un port de shared/domain (probado con node --test).
// Con API vacía: modo LOCAL (datos solo en este navegador).
// Con API configurada: modo COMPARTIDO (Google Sheets + Drive vía Apps Script, hora oficial del servidor).
const API = 'https://script.google.com/macros/s/AKfycbwXOa0LKFg3Syfyj8jONde2aOLn1nk6IqlN6RZJdCgDrakQg4H27J_27uR6qvmfIlNU/exec';

const $ = (id) => document.getElementById(id);
const OFFSET_LIMA_MIN = -300;
const KEY = 'ctrlasis_proto_v1';
const REMOTO = !!API;
const MIN_FOTO_BYTES = 5000;              // menos que esto = imagen vacía u oscura
const VENTANA_SECUENCIA_MS = 16 * 3600 * 1000; // un ingreso sin salida deja de bloquear pasadas 16 h

// Personal de Punto Express (los identificadores coinciden con los del servidor)
const PERSONAL = [
  ['TRB0009', 'ESCAJADILLO DELGADO, JOHANNA'],
  ['TRB0010', 'ESQUEN RIJALBA, GARDY'],
  ['TRB0011', 'ESQUEN RIJALBA, GINA'],
  ['TRB0012', 'MAMANI CHIPANA, LEYDI'],
  ['TRB0013', 'MAMANI CHIPANA, PAMELA'],
  ['TRB0014', 'ZEVALLOS, YAMILHE ANTUANETH'],
  ['TRB0015', 'CHICHIPE ROJAS, LESLIE MAYTHE'],
];
const DB = JSON.parse(localStorage.getItem(KEY) || 'null') || {
  proyecto: { id: 'PRY001', nombre: 'Punto Express', punto: { lat: -12.0464, lng: -77.0428, radioM: 150 }, precisionMaxM: 100 },
  trabajadores: [],
  marcaciones: [],
};
// Horario variable, sin ventana: cualquier hora es válida para registrar
DB.trabajadores = PERSONAL.map(([id, nombres]) => ({ id, nombres, cargo: 'Usuario', variable: true, inicioMin: 0, finMin: 1439, tol: 0 }));
const guardar = () => {
  try {
    const copia = REMOTO ? { ...DB, marcaciones: [] } : DB; // en modo compartido la verdad está en el servidor
    localStorage.setItem(KEY, JSON.stringify(copia)); return true;
  } catch { return false; }
};

// ---- claves ----
// Trabajador: la clave se guarda en este navegador solo hasta cerrarlo, salvo que marque "Recordar".
// Administrador: solo durante la sesión del navegador.
const nombreClave = (q) => (q === 'ADMIN' ? 'ctrlasis_admin' : 'ctrlasis_clave_' + q);
const claveGuardada = (q) => sessionStorage.getItem(nombreClave(q)) || (q === 'ADMIN' ? null : localStorage.getItem(nombreClave(q)));
const guardarClave = (q, c, recordar) => (recordar && q !== 'ADMIN' ? localStorage : sessionStorage).setItem(nombreClave(q), c);
const olvidarClave = (q) => { sessionStorage.removeItem(nombreClave(q)); localStorage.removeItem(nombreClave(q)); };

let vista = 'inicio'; // 'inicio' | 'trabajador' | 'admin'
const vistaAdmin = () => vista === 'admin';
let sesionOk = false; // el trabajador ya validó su clave
let hojaUrl = '';     // enlace a Google Sheets (solo lo recibe el administrador)
let usuarioId = DB.trabajadores[0].id;

// Ventana propia para la clave (caracteres ocultos). Devuelve { clave, recordar } o null si cancela.
function pedirClave(titulo, sub, error, conRecordar) {
  return new Promise((resolve) => {
    const d = $('dlg-clave');
    $('c-titulo').textContent = titulo; $('c-sub').textContent = sub; $('c-error').textContent = error || '';
    $('c-input').value = ''; $('c-recordar').checked = false; $('c-recordar-fila').classList.toggle('hidden', !conRecordar);
    let hecho = false;
    const fin = (v) => { if (hecho) return; hecho = true; d.close(); resolve(v); };
    $('f-clave').onsubmit = (e) => {
      e.preventDefault();
      const c = $('c-input').value.trim().toUpperCase(); // las claves son en mayúsculas; evita errores con el teclado del celular
      if (!c) { $('c-error').textContent = 'Escribe tu clave.'; return; }
      fin({ clave: c, recordar: $('c-recordar').checked });
    };
    $('c-x').onclick = () => fin(null);
    d.oncancel = () => fin(null);
    d.showModal(); $('c-input').focus();
  });
}

async function api(action, datos = {}, quienForzado) {
  const quien = quienForzado || (vistaAdmin() ? 'ADMIN' : usuarioId);
  const t = DB.trabajadores.find((x) => x.id === quien);
  let error = '';
  for (;;) {
    let clave = claveGuardada(quien), viaDialogo = false, recordar = false;
    if (!clave) {
      const r = await pedirClave(
        quien === 'ADMIN' ? 'Acceso administrador' : `Hola, ${nombreCorto(t ? t.nombres : quien)}`,
        quien === 'ADMIN' ? 'Escribe la clave del administrador.' : 'Escribe tu clave personal para entrar.',
        error, quien !== 'ADMIN');
      if (!r) throw new Error('Se requiere la clave.');
      clave = r.clave; recordar = r.recordar; viaDialogo = true;
    }
    const resp = await fetch(API, { method: 'POST', body: JSON.stringify({ usuario: quien, clave, action, ...datos }) });
    const j = await resp.json();
    if (j.ok) { if (viaDialogo) guardarClave(quien, clave, recordar); return j; }
    if (j.error === 'bloqueado') { olvidarClave(quien); throw new Error('Demasiados intentos fallidos. Espera 10 minutos.'); }
    if (j.error === 'clave') { // clave incorrecta: se vuelve a pedir en la misma ventana
      olvidarClave(quien);
      error = viaDialogo ? 'Clave incorrecta. Inténtalo de nuevo.' : 'Tu clave guardada ya no es válida. Escríbela de nuevo.';
      continue;
    }
    throw new Error(j.error === 'no autorizado' ? 'No tienes permiso para esta acción.' : (j.error || 'Error del servidor'));
  }
}
async function sincronizar() {
  if (!REMOTO) return;
  const adm = vistaAdmin();
  try {
    const j = await api(adm ? 'list' : 'miHistorial');
    DB.marcaciones = j.marcaciones.map(normalizarMarcacion)
      .filter((m) => DB.trabajadores.some((t) => t.id === m.trabajadorId)); // oculta registros de personas de versiones anteriores
    if (adm && j.hoja) hojaUrl = j.hoja; // el servidor solo entrega el enlace al administrador
    if (j.sede) DB.proyecto.punto = j.sede;
    if (!adm) sesionOk = true;
    $('modo').textContent = 'Conectado · actualizado ' + lima(new Date()).toISOString().slice(11, 19);
    $('aviso').textContent = '';
  } catch (e) {
    DB.marcaciones = []; // sin autorización no se muestra nada
    if (!adm) sesionOk = false;
    $('modo').textContent = 'Sin acceso';
    $('aviso').textContent = e.message;
  }
}

// ---- dominio ----
const aRad = (g) => (g * Math.PI) / 180;
function haversineM(a, b) {
  const dLat = aRad(b.lat - a.lat), dLng = aRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aRad(a.lat)) * Math.cos(aRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const lima = (d) => new Date(d.getTime() + OFFSET_LIMA_MIN * 60000);
const fechaLima = (d) => lima(d).toISOString().slice(0, 10);
const minDia = (d) => { const l = lima(d); return l.getUTCHours() * 60 + l.getUTCMinutes(); };
const hhmm = (d) => lima(d).toISOString().slice(11, 16);
function fechaJornada(d, t, tipo) {
  const hoy = fechaLima(d);
  if (tipo === 'SALIDA' && t.finMin <= t.inicioMin && minDia(d) < t.inicioMin) {
    const x = new Date(hoy + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10);
  }
  return hoy;
}
const fueraVentana = (d, t) => !!t.variable && (minDia(d) < t.inicioMin || minDia(d) > t.finMin);
function tardanza(d, t) {
  if (t.variable) return 0;
  let r = minDia(d) - t.inicioMin;
  if (t.finMin <= t.inicioMin && r < -720) r += 1440;
  return r > t.tol ? r : 0;
}
function evaluarUbicacion(c) {
  if (!c) return { estado: 'UBICACION_NO_DISPONIBLE', dist: null };
  const dist = Math.round(haversineM(c, DB.proyecto.punto) * 10) / 10;
  if (c.precisionM > DB.proyecto.precisionMaxM) return { estado: 'UBICACION_IMPRECISA', dist };
  return { estado: dist <= DB.proyecto.punto.radioM ? 'DENTRO_DE_ZONA' : 'FUERA_DE_ZONA', dist };
}
// Normaliza lo que llega de la hoja: fechas como texto AAAA-MM-DD, hora en ISO y validación CONFORME
const normalizarMarcacion = (m) => {
  const comoFecha = (x) => (typeof x === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(x) && !isNaN(new Date(x)) ? new Date(x) : null);
  const f = comoFecha(m.fechaJornada); if (f) m.fechaJornada = fechaLima(f);
  const t = comoFecha(m.ts); if (t) m.ts = t.toISOString();
  m.validacion = 'CONFORME';
  return m;
};
const cargoDe = (m) => (DB.trabajadores.find((t) => t.id === m.trabajadorId) || {}).cargo || m.cargo || '—';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enlaceMapa = (m) => (m.lat != null && m.lng != null ? `<a href="https://www.google.com/maps?q=${Number(m.lat)},${Number(m.lng)}" target="_blank" rel="noopener">Ver en mapa</a>` : '—');
// "ESCAJADILLO DELGADO, JOHANNA" -> nombre "Johanna" / iniciales "JO" (2 letras del nombre: así no se repiten entre hermanos)
const partesNombre = (n) => { const [ap, no] = String(n).split(','); return { apellidos: (ap || '').trim().split(/\s+/), nombres: (no || ap || '').trim().split(/\s+/) }; };
const capitalizar = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const nombreCorto = (n) => capitalizar(partesNombre(n).nombres[0] || n);
const iniciales = (n) => (partesNombre(n).nombres[0] || '?').slice(0, 2).toUpperCase();

// ---- navegación ----
function mostrar(v) {
  vista = v;
  $('v-inicio').classList.toggle('hidden', v !== 'inicio');
  $('v-trab').classList.toggle('hidden', v !== 'trabajador');
  $('v-admin').classList.toggle('hidden', v !== 'admin');
  $('b-volver').classList.toggle('hidden', v === 'inicio');
  $('b-volver').textContent = v === 'admin' ? 'Salir' : 'Cambiar usuario';
  if (v === 'inicio') $('modo').textContent = '';
  window.scrollTo(0, 0);
}
function pintarInicio() {
  $('lista-usuarios').innerHTML = DB.trabajadores.map((t) =>
    `<button class="usuario" data-id="${esc(t.id)}"><span class="avatar">${esc(iniciales(t.nombres))}</span><span><span class="nom">${esc(t.nombres)}</span><small>${esc(t.cargo)}</small></span></button>`).join('');
  $('lista-usuarios').querySelectorAll('button[data-id]').forEach((b) => b.onclick = () => entrarUsuario(b.dataset.id));
}
function entrarUsuario(id) {
  usuarioId = id; sesionOk = false; DB.marcaciones = [];
  mostrar('trabajador'); pintarTrab();
  refrescar(); // pide la clave si hace falta
}
function volver() {
  if (vista === 'trabajador') sessionStorage.removeItem(nombreClave(usuarioId)); // en equipos compartidos no queda la sesión abierta
  if (vista === 'admin') { olvidarClave('ADMIN'); hojaUrl = ''; $('a-hoja').classList.add('hidden'); }
  sesionOk = false; DB.marcaciones = []; $('aviso').textContent = '';
  mostrar('inicio');
}

// ---- vista trabajador ----
const trab = () => DB.trabajadores.find((t) => t.id === usuarioId);
function pintarTrab() {
  const t = trab();
  const hoy = fechaLima(new Date());
  const mias = DB.marcaciones.filter((m) => m.trabajadorId === t.id).sort((a, b) => b.ts.localeCompare(a.ts));
  const ult = mias[0];
  $('t-nombre').textContent = t.nombres;
  $('t-datos').textContent = `${t.cargo} · Horario variable · ${hoy}`;
  $('t-estado').innerHTML = ult
    ? `Última marcación: <b>${esc(ult.tipo)}</b> a las ${hhmm(new Date(ult.ts))} (${esc(ult.fechaJornada)})`
    : 'Sin marcaciones todavía.';
  const reciente = ult && (Date.now() - new Date(ult.ts).getTime()) < VENTANA_SECUENCIA_MS;
  const abierta = ult && ult.tipo === 'INGRESO' && reciente;
  if (ult && ult.tipo === 'INGRESO' && !reciente) $('t-estado').innerHTML += ' <span class="b warn">Ingreso anterior sin salida</span>';
  const bloqueado = REMOTO && !sesionOk; // falta validar la clave personal
  $('b-login').classList.toggle('hidden', !bloqueado);
  if (bloqueado) $('t-estado').textContent = 'Ingresa con tu clave personal para ver tus marcaciones y marcar.';
  $('b-ing').disabled = bloqueado || !!abierta;
  $('b-sal').disabled = bloqueado || !abierta;
  $('t-hist').innerHTML = '<tr><th>Jornada</th><th>Tipo</th><th>Hora</th><th>Dirección (aprox.)</th><th>Estado</th><th></th></tr>' +
    mias.slice(0, 10).map((m) => `<tr><td>${esc(m.fechaJornada)}</td><td>${esc(m.tipo)}</td><td>${hhmm(new Date(m.ts))}</td><td>${esc(m.direccion) || '<span class="muted">—</span>'}</td><td>${m.minTardanza ? `<span class="b warn">Tardanza ${Number(m.minTardanza)} min</span>` : '<span class="b ok">Registrado</span>'}</td><td><button class="sm sec" data-id="${esc(m.id)}">Ver foto</button></td></tr>`).join('');
  $('t-hist').querySelectorAll('button[data-id]').forEach((b) => b.onclick = () => detalle(b.dataset.id));
}

// ---- marcación: cámara + GPS ----
let stream = null, tipoActual = null, fotoData = null, nonce = null, enviando = false;
const dlg = $('dlg');
function cerrarCamara() { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } $('video').srcObject = null; }

async function abrirMarcacion(tipo) {
  tipoActual = tipo; fotoData = null; enviando = false; $('d-ok').disabled = false;
  nonce = crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase(); // solicitud única; el id de la marcación se deriva de ella
  $('d-titulo').textContent = 'Marcar ' + tipo;
  $('foto').classList.add('hidden'); $('video').classList.remove('hidden'); $('marco').classList.remove('hidden');
  $('d-cap').classList.remove('hidden'); $('d-rep').classList.add('hidden'); $('d-ok').classList.add('hidden');
  $('d-msg').textContent = 'Posiciona tu rostro dentro del marco y toma la foto.';
  dlg.showModal();
  $('d-cap').disabled = true; // se habilita cuando la cámara ya está mostrando imagen
  $('video').onloadeddata = () => { $('d-cap').disabled = false; };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 720, height: 960 }, audio: false });
    $('video').srcObject = stream;
  } catch (e) {
    $('d-cap').classList.add('hidden');
    $('d-msg').textContent = e.name === 'NotAllowedError'
      ? 'Permiso de cámara denegado. Actívalo en el navegador para marcar. (Sin foto no se confirma una marcación normal.)'
      : 'No se encontró una cámara disponible. En el sistema real existirá un procedimiento excepcional autorizado.';
  }
}
function capturar() {
  const v = $('video');
  if (!v.videoWidth || v.readyState < 2) { $('d-msg').textContent = 'La cámara aún no está lista. Espera un segundo e inténtalo de nuevo.'; return; }
  const w = 480, h = Math.round((w * v.videoHeight) / v.videoWidth) || 640;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.translate(w, 0); ctx.scale(-1, 1); ctx.drawImage(v, 0, 0, w, h);
  // Rechaza imágenes vacías u oscuras (cámara tapada, sin luz o captura antes de tiempo)
  const px = ctx.getImageData(0, 0, w, h).data; let s1 = 0, s2 = 0, n = 0;
  for (let i = 0; i < px.length; i += 64) { const l = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]; s1 += l; s2 += l * l; n++; }
  const media = s1 / n, desv = Math.sqrt(Math.max(0, s2 / n - media * media));
  const data = c.toDataURL('image/jpeg', 0.6);
  const bytes = Math.round((data.length - 23) * 0.75);
  if (media < 18 || desv < 6 || bytes < MIN_FOTO_BYTES) {
    $('d-msg').textContent = 'La foto salió vacía u oscura. Mejora la luz, descubre la cámara y vuelve a intentarlo.';
    return;
  }
  fotoData = data;
  $('foto').src = fotoData; $('foto').classList.remove('hidden'); $('video').classList.add('hidden'); $('marco').classList.add('hidden');
  $('d-cap').classList.add('hidden'); $('d-rep').classList.remove('hidden'); $('d-ok').classList.remove('hidden');
  $('d-msg').textContent = 'Revisa la foto. Puedes repetirla antes de confirmar.';
}
const obtenerGPS = () => new Promise((res) => {
  if (!navigator.geolocation) return res({ error: 'Este navegador no soporta geolocalización.' });
  navigator.geolocation.getCurrentPosition(
    (p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, precisionM: Math.round(p.coords.accuracy) }),
    (e) => res({ error: e.code === 1 ? 'Permiso de ubicación denegado.' : e.code === 3 ? 'La ubicación tardó demasiado.' : 'Ubicación no disponible.' }),
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
});
async function confirmar() {
  if (enviando || !fotoData) return; // idempotencia: ignora doble toque
  enviando = true; $('d-ok').disabled = true; $('d-msg').textContent = 'Obteniendo ubicación…';
  const g = await obtenerGPS();
  const gps = g.error ? null : g;
  const ahora = new Date(); const t = trab();
  const ubi = evaluarUbicacion(gps);
  const tipo = tipoActual;
  const reg = {
    id: 'MRC-' + nonce, trabajadorId: t.id, nombres: t.nombres, cargo: t.cargo, tipo,
    ts: ahora.toISOString(), fechaJornada: fechaJornada(ahora, t, tipo),
    minTardanza: tipo === 'INGRESO' ? tardanza(ahora, t) : 0,
    lat: gps?.lat ?? null, lng: gps?.lng ?? null, precisionM: gps?.precisionM ?? null,
    distM: ubi.dist, estadoUbicacion: ubi.estado, fueraVentana: fueraVentana(ahora, t),
    validacion: 'CONFORME',
  };
  try {
    if (REMOTO) {
      $('d-msg').textContent = 'Guardando marcación y foto…';
      const j = await api('marcar', { registro: reg, foto: fotoData }); // el servidor fija la hora oficial
      reg.ts = j.ts; reg.fotoId = j.fotoId;
      await sincronizar();
    } else {
      reg.foto = fotoData;
      if (!DB.marcaciones.some((m) => m.id === reg.id)) DB.marcaciones.push(reg);
      if (!guardar()) { DB.marcaciones = DB.marcaciones.filter((m) => m.id !== reg.id); throw new Error('Almacenamiento lleno: borra datos de prueba en el panel.'); }
    }
  } catch (e) { // no se confirma si no se guardó la evidencia; se puede reintentar sin duplicar
    $('d-msg').textContent = 'La marcación NO se confirmó: ' + e.message + ' Puedes reintentar.';
    enviando = false; $('d-ok').disabled = false; return;
  }
  let aviso = '';
  if (g.error) aviso = ' Ubicación: ' + g.error;
  cerrarCamara(); dlg.close(); pintarTrab();
  if (aviso) alert('Marcación registrada.' + aviso);
}

// ---- vista admin ----
// Empareja cada INGRESO con la SALIDA siguiente de la misma persona (hasta 16 h, aunque pase la medianoche).
// La jornada lleva la fecha del ingreso. Estados: COMPLETA, EN_TURNO (aún puede marcar), SIN_SALIDA, SIN_INGRESO.
function armarJornadas(marcas, ahoraMs) {
  const porPersona = {};
  marcas.forEach((m) => { (porPersona[m.trabajadorId] ||= []).push(m); });
  const res = [];
  Object.values(porPersona).forEach((lista) => {
    let abierto = null;
    const cerrar = () => {
      if (!abierto) return;
      res.push({ id: abierto.trabajadorId, fecha: abierto.fechaJornada, ingreso: abierto.ts, salida: null, estado: ahoraMs - Date.parse(abierto.ts) < VENTANA_SECUENCIA_MS ? 'EN_TURNO' : 'SIN_SALIDA' });
      abierto = null;
    };
    lista.slice().sort((a, b) => a.ts.localeCompare(b.ts)).forEach((m) => {
      if (m.tipo === 'INGRESO') { cerrar(); abierto = m; return; }
      if (abierto && Date.parse(m.ts) - Date.parse(abierto.ts) < VENTANA_SECUENCIA_MS) {
        res.push({ id: m.trabajadorId, fecha: abierto.fechaJornada, ingreso: abierto.ts, salida: m.ts, estado: 'COMPLETA' });
        abierto = null;
      } else {
        cerrar();
        res.push({ id: m.trabajadorId, fecha: m.fechaJornada, ingreso: null, salida: m.ts, estado: 'SIN_INGRESO' });
      }
    });
    cerrar();
  });
  return res;
}
const fechaCorta = (f) => String(f).split('-').reverse().join('/');
const personaCorta = (id) => {
  const t = DB.trabajadores.find((x) => x.id === id);
  return t ? `${nombreCorto(t.nombres)} ${capitalizar(partesNombre(t.nombres).apellidos[0])}` : id;
};
function pintarResumen(jornadas) {
  const hora = (ts) => (ts ? hhmm(new Date(ts)) : '—');
  const chip = (j) => `<span class="chip ${j.estado === 'COMPLETA' ? 'c-ok' : j.estado === 'EN_TURNO' ? 'c-turno' : 'c-falta'}">${esc(personaCorta(j.id))} <small>${j.estado === 'COMPLETA' ? `${hora(j.ingreso)}–${hora(j.salida)}` : j.estado === 'SIN_INGRESO' ? `falta ingreso · salió ${hora(j.salida)}` : j.estado === 'SIN_SALIDA' ? `falta salida · entró ${hora(j.ingreso)}` : `entró ${hora(j.ingreso)}`}</small></span>`;
  const celda = (lista) => lista.sort((a, b) => personaCorta(a.id).localeCompare(personaCorta(b.id))).map(chip).join('') || '<span class="muted">—</span>';
  const porFecha = {};
  jornadas.forEach((j) => { (porFecha[j.fecha] ||= []).push(j); });
  $('r-fecha').innerHTML = '<tr><th>Fecha</th><th>Registro completo</th><th>Registro incompleto</th><th>En turno</th></tr>' +
    (Object.keys(porFecha).sort().reverse().map((f) => {
      const de = (...e) => porFecha[f].filter((j) => e.includes(j.estado));
      return `<tr><td class="nowrap">${esc(fechaCorta(f))}</td><td>${celda(de('COMPLETA'))}</td><td>${celda(de('SIN_SALIDA', 'SIN_INGRESO'))}</td><td>${celda(de('EN_TURNO'))}</td></tr>`;
    }).join('') || '<tr><td colspan="4" class="muted">Sin jornadas.</td></tr>');
  $('r-persona').innerHTML = '<tr><th>Trabajador</th><th>Completas</th><th>Sin salida</th><th>Fechas sin salida</th></tr>' +
    DB.trabajadores.map((t) => {
      const suyas = jornadas.filter((j) => j.id === t.id);
      const falta = suyas.filter((j) => j.estado === 'SIN_SALIDA').map((j) => j.fecha).sort();
      return `<tr><td>${esc(t.nombres)}</td><td>${suyas.filter((j) => j.estado === 'COMPLETA').length}</td><td>${falta.length ? `<span class="b bad">${falta.length}</span>` : '0'}</td><td>${falta.map((x) => esc(fechaCorta(x))).join(', ') || '<span class="muted">—</span>'}</td></tr>`;
    }).join('');
}
function pintarAdmin() {
  const f = $('f-fecha').value; // vacío = todas las fechas
  const del = DB.marcaciones.filter((m) => !f || m.fechaJornada === f).sort((a, b) => b.ts.localeCompare(a.ts));
  const porT = {}; del.forEach((m) => { (porT[m.trabajadorId + '|' + m.fechaJornada] ||= []).push(m); });
  const jornadas = Object.keys(porT).length;
  const tard = del.filter((m) => m.tipo === 'INGRESO' && m.minTardanza > 0).length;
  // se arman con todas las marcaciones y después se filtra, para no cortar turnos que pasan la medianoche
  const resumen = armarJornadas(DB.marcaciones, Date.now()).filter((j) => !f || j.fecha === f);
  const sinSalida = resumen.filter((j) => j.estado === 'SIN_SALIDA').length;
  pintarResumen(resumen);
  const activos = DB.trabajadores.length;
  const kpi = (n, t) => `<div class="kpi"><b>${n}</b>${t}</div>`;
  $('kpis').innerHTML = f
    ? kpi(activos, 'Trabajadores activos') + kpi(jornadas, 'Presentes') + kpi(activos - jornadas, 'Sin marcación (¹)') + kpi(tard, 'Tardanzas') + kpi(sinSalida, 'Jornadas sin salida') + kpi(Math.round((jornadas / activos) * 100) + '%', '% asistencia (presentes/activos)')
    : kpi(del.length, 'Marcaciones (todas las fechas)') + kpi(jornadas, 'Jornadas con marcación') + kpi(tard, 'Tardanzas') + kpi(sinSalida, 'Jornadas sin salida');
  if (hojaUrl) { $('a-hoja').href = hojaUrl; $('a-hoja').classList.remove('hidden'); }
  $('a-tabla').innerHTML = '<tr><th>Fecha</th><th>Trabajador</th><th>Cargo</th><th>Tipo</th><th>Hora</th><th>Dirección (aprox.)</th><th>Mapa</th><th>Validación</th><th></th></tr>' +
    (del.map((m) => `<tr><td>${esc(m.fechaJornada)}</td><td>${esc(m.nombres)}</td><td>${esc(cargoDe(m))}</td><td>${esc(m.tipo)}</td><td>${hhmm(new Date(m.ts))}</td><td>${esc(m.direccion) || '<span class="muted">—</span>'}</td><td>${enlaceMapa(m)}</td><td><span class="b ${m.validacion === 'CONFORME' ? 'ok' : 'warn'}">${esc(m.validacion)}</span></td><td><button class="sm sec" data-id="${esc(m.id)}">Ver</button></td></tr>`).join('') || '<tr><td colspan="9" class="muted">Sin marcaciones' + (f ? ' en esta fecha. Pulsa “Ver todas las fechas”.' : '.') + '</td></tr>') +
    '<tr><td colspan="9" class="muted">¹ En el sistema real “ausente” solo aplica a quien estaba programado ese día.</td></tr>';
  $('a-tabla').querySelectorAll('button[data-id]').forEach((b) => b.onclick = () => detalle(b.dataset.id));
}
async function detalle(id) {
  const m = DB.marcaciones.find((x) => x.id === id);
  $('det-c').innerHTML = `<h3 style="margin-top:0">${esc(m.nombres)}</h3>
    <div id="det-foto" class="muted">Cargando foto…</div>
    <p>${esc(m.tipo)} · ${esc(m.ts)} (UTC)<br>Hora Lima: ${hhmm(new Date(m.ts))} · Jornada ${esc(m.fechaJornada)}<br>
    Lat/Lng: ${m.lat ?? '—'}, ${m.lng ?? '—'} · precisión ${m.precisionM ?? '—'} m · ${enlaceMapa(m)}<br>Dirección aprox.: ${esc(m.direccion) || '—'}<br>ID ${esc(m.id)}</p>`;
  $('det').showModal();
  const ponerFoto = (src) => { $('det-foto').outerHTML = `<img src="${src}" style="width:100%;border-radius:12px" alt="Evidencia">`; };
  if (m.foto) return ponerFoto(m.foto);
  if (REMOTO && m.fotoId) {
    try { ponerFoto((await api(vistaAdmin() ? 'foto' : 'miFoto', { fotoId: m.fotoId })).dataUrl); } catch (e) { $('det-foto').textContent = 'No se pudo cargar la foto: ' + e.message; }
  } else $('det-foto').textContent = 'Sin foto.';
}
function exportarCSV() {
  const cab = ['id', 'trabajadorId', 'nombres', 'cargo', 'tipo', 'ts_utc', 'fechaJornada', 'minTardanza', 'lat', 'lng', 'precisionM', 'direccion', 'validacion'];
  const celda = (v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const filas = DB.marcaciones.map((m) => cab.map((k) => celda(k === 'ts_utc' ? m.ts : k === 'cargo' ? cargoDe(m) : m[k])).join(','));
  const url = URL.createObjectURL(new Blob(['﻿' + [cab.join(','), ...filas].join('\r\n')], { type: 'text/csv' }));
  Object.assign(document.createElement('a'), { href: url, download: 'marcaciones_punto_express.csv' }).click();
  URL.revokeObjectURL(url);
}

// ---- administración de claves de trabajadores (solo administrador) ----
async function gestionarClaves() {
  if (!REMOTO) return alert('Las claves individuales aplican en modo compartido.');
  let estado = {};
  try { (await api('usuarios', {}, 'ADMIN')).usuarios.forEach((u) => { estado[u.id] = u; }); }
  catch (e) { return alert(e.message); }
  $('det-c').innerHTML = `<h3 style="margin-top:0">Claves de trabajadores</h3>
    <p class="muted">La clave se muestra <b>una sola vez</b> al generarla: anótala y entrégala a cada persona. El sistema solo guarda su huella cifrada.</p>
    <table>${DB.trabajadores.map((t) => `<tr><td>${esc(t.nombres)}</td><td id="c-${esc(t.id)}">${estado[t.id] && estado[t.id].activo !== false ? '<span class="b ok">Con clave</span>' : '<span class="b gris">Sin clave</span>'}</td><td><button class="sm sec" data-id="${esc(t.id)}">${estado[t.id] ? 'Restablecer' : 'Generar'}</button></td></tr>`).join('')}</table>`;
  $('det-c').querySelectorAll('button[data-id]').forEach((b) => b.onclick = async () => {
    const t = DB.trabajadores.find((x) => x.id === b.dataset.id);
    if (estado[t.id] && !confirm(`¿Restablecer la clave de ${t.nombres}? La anterior dejará de funcionar.`)) return;
    try {
      const j = await api('setClave', { id: t.id, nombres: t.nombres }, 'ADMIN');
      estado[t.id] = { tieneClave: true };
      $('c-' + t.id).innerHTML = `Nueva clave: <code style="font-size:18px;font-weight:700;letter-spacing:2px">${esc(j.clave)}</code>`;
      b.textContent = 'Restablecer';
    } catch (e) { alert('No se pudo generar la clave: ' + e.message); }
  });
  $('det').showModal();
}

// ---- arranque ----
// Una sola consulta a la vez: evita que dos clics seguidos abran dos veces la ventana de la clave
let enCurso = null;
function refrescar() {
  if (enCurso) return enCurso;
  const quien = vistaAdmin() ? 'ADMIN' : usuarioId;
  const textoLogin = $('b-login').textContent;
  if (REMOTO) { $('modo').textContent = 'Verificando…'; $('b-login').disabled = true; $('b-login').textContent = 'Verificando…'; $('b-act').disabled = true; }
  enCurso = (async () => {
    try {
      await sincronizar();
      if (vista === 'admin') pintarAdmin(); else if (vista === 'trabajador') pintarTrab();
    } finally {
      enCurso = null;
      $('b-login').disabled = false; $('b-login').textContent = textoLogin; $('b-act').disabled = false;
    }
    const ahora = vistaAdmin() ? 'ADMIN' : usuarioId;
    if (vista !== 'inicio' && ahora !== quien && claveGuardada(ahora)) refrescar(); // cambió de pantalla o de persona mientras cargaba
  })();
  return enCurso;
}
$('b-admin').onclick = () => { mostrar('admin'); pintarAdmin(); refrescar(); };
$('b-volver').onclick = volver;
$('b-login').onclick = refrescar;
$('b-ing').onclick = () => abrirMarcacion('INGRESO');
$('b-sal').onclick = () => abrirMarcacion('SALIDA');
$('d-cap').onclick = capturar;
$('d-rep').onclick = () => { fotoData = null; $('foto').classList.add('hidden'); $('video').classList.remove('hidden'); $('marco').classList.remove('hidden'); $('d-cap').classList.remove('hidden'); $('d-rep').classList.add('hidden'); $('d-ok').classList.add('hidden'); };
$('d-ok').onclick = confirmar;
$('d-x').onclick = () => { cerrarCamara(); dlg.close(); };
dlg.addEventListener('close', cerrarCamara);
$('f-fecha').value = ''; $('f-fecha').onchange = pintarAdmin; // por defecto: todas las fechas
$('b-todas').onclick = () => { $('f-fecha').value = ''; pintarAdmin(); };
$('b-csv').onclick = exportarCSV;
$('b-act').onclick = refrescar;
$('b-claves').onclick = gestionarClaves;
$('b-reset').onclick = () => {
  if (REMOTO) return alert('En modo compartido los registros viven en la hoja de Google Sheets del administrador.');
  if (confirm('¿Borrar todas las marcaciones de prueba?')) { DB.marcaciones = []; guardar(); pintarAdmin(); }
};
setInterval(() => { $('reloj').textContent = 'Hora Lima: ' + lima(new Date()).toISOString().slice(11, 19); }, 1000);
// Actualización automática: solo si ya hay una clave válida guardada; nunca abre la ventana de la clave
if (REMOTO) setInterval(() => {
  const quien = vistaAdmin() ? 'ADMIN' : usuarioId;
  if (vista !== 'inicio' && !dlg.open && !$('dlg-clave').open && !document.hidden && claveGuardada(quien)) refrescar();
}, 30000);
pintarInicio();
mostrar('inicio');

// ---- instalar como aplicación ----
// Android/PC: se usa el aviso propio del navegador. iPhone no lo ofrece: se muestran los pasos.
let avisoInstalar = null;
const esInstalada = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const esIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// El aviso superior se puede cerrar (vuelve a salir al abrir de nuevo); el botón del inicio queda siempre.
const ocultarAviso = () => $('aviso-app').classList.add('hidden');
$('b-instalar').classList.toggle('hidden', esInstalada());
$('aviso-app').classList.toggle('hidden', esInstalada() || !!sessionStorage.getItem('ctrlasis_sin_aviso'));
$('b-cerrar-aviso').onclick = () => { sessionStorage.setItem('ctrlasis_sin_aviso', '1'); ocultarAviso(); };
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); avisoInstalar = e; });
window.addEventListener('appinstalled', () => { avisoInstalar = null; $('b-instalar').classList.add('hidden'); ocultarAviso(); });
$('b-instalar-aviso').onclick = () => $('b-instalar').onclick();
$('b-instalar').onclick = async () => {
  if (avisoInstalar) {
    const aviso = avisoInstalar; avisoInstalar = null; // el navegador solo permite usarlo una vez
    aviso.prompt();
    return;
  }
  const pasos = esIOS()
    ? ['Abre esta página en <b>Safari</b>.', 'Toca el botón <b>Compartir</b> (cuadrado con una flecha hacia arriba).', 'Elige <b>Agregar a inicio</b> y luego <b>Agregar</b>.']
    : ['Abre esta página en <b>Chrome</b> (no dentro de WhatsApp).', 'Toca el menú <b>⋮</b> arriba a la derecha.', 'Elige <b>Instalar aplicación</b> o <b>Agregar a pantalla principal</b>.'];
  $('det-c').innerHTML = `<h3 style="margin-top:0">Instalar Punto Express</h3><ol>${pasos.map((p) => `<li style="margin-bottom:8px">${p}</li>`).join('')}</ol>`;
  $('det').showModal();
};
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
