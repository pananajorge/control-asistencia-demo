'use strict';
// PROTOTIPO: la lógica de geo/jornada es un port de shared/domain (probado con node --test).
// Persistencia en localStorage (SIMULADA; el sistema real usa Firestore + Cloud Functions + Drive).

const $ = (id) => document.getElementById(id);
const OFFSET_LIMA_MIN = -300;
const KEY = 'ctrlasis_proto_v1';

const DB = JSON.parse(localStorage.getItem(KEY) || 'null') || {
  proyecto: { id: 'PRY001', nombre: 'Proyecto Demo Lima', punto: { lat: -12.0464, lng: -77.0428, radioM: 150 }, precisionMaxM: 100 },
  trabajadores: [
    { id: 'TRB0001', nombres: 'PÉREZ GARCÍA, ANA (ficticio)', cargo: 'Asistente administrativa', inicioMin: 480, finMin: 1020, tol: 10 },
    { id: 'TRB0002', nombres: 'QUISPE RAMOS, LUIS (ficticio)', cargo: 'Operario', inicioMin: 1320, finMin: 360, tol: 10 },
  ],
  marcaciones: [],
};
// Retira los trabajadores ficticios iniciales (también de datos ya guardados en el navegador).
const FICTICIOS = ['TRB0001', 'TRB0002'];
DB.trabajadores = DB.trabajadores.filter((t) => !FICTICIOS.includes(t.id));
DB.marcaciones = DB.marcaciones.filter((m) => !FICTICIOS.includes(m.trabajadorId)); // sus marcaciones de prueba también
// Trabajadores añadidos (cargo por definir, horario diurno 08:00–17:00). Se fusionan por id
// para que también aparezcan en navegadores que ya tenían datos guardados.
[
  ['TRB0003', 'Pedro Acero'], ['TRB0004', 'Adolfo Araoz'], ['TRB0005', 'Jorge Panana'],
  ['TRB0006', 'Pedro Gutierrez'], ['TRB0007', 'Carlos Perez'], ['TRB0008', 'Marina Yaranga'],
].forEach(([id, nombres]) => {
  // Horario variable: se considera asistencia entre 07:00 y 18:00; sin tardanza.
  const cfg = { variable: true, inicioMin: 420, finMin: 1080, tol: 0 };
  const t = DB.trabajadores.find((x) => x.id === id);
  if (t) Object.assign(t, cfg); // actualiza datos ya guardados en el navegador
  else DB.trabajadores.push({ id, nombres, cargo: 'Por definir', ...cfg });
});
const guardar = () => {
  try { localStorage.setItem(KEY, JSON.stringify(DB)); return true; } catch { return false; }
};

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
  if (t.variable) return 0; // horario variable: no hay tardanza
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

// ---- vista trabajador ----
let usuarioId = DB.trabajadores[0].id;
const trab = () => DB.trabajadores.find((t) => t.id === usuarioId);
function pintarTrab() {
  const t = trab();
  const hoy = fechaLima(new Date());
  const mias = DB.marcaciones.filter((m) => m.trabajadorId === t.id).sort((a, b) => b.ts.localeCompare(a.ts));
  const ult = mias[0];
  $('t-nombre').textContent = t.nombres;
  const h = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  $('t-datos').textContent = `${t.cargo} · ${DB.proyecto.nombre} · ${t.variable ? 'Horario variable' : 'Horario'} ${h(t.inicioMin)}–${h(t.finMin)}${t.finMin <= t.inicioMin ? ' (nocturno)' : ''} · ${hoy}`;
  $('t-estado').innerHTML = ult
    ? `Última marcación: <b>${ult.tipo}</b> a las ${hhmm(new Date(ult.ts))} (${ult.fechaJornada})`
    : 'Sin marcaciones todavía.';
  const abierta = ult && ult.tipo === 'INGRESO';
  $('b-ing').disabled = !!abierta;
  $('b-sal').disabled = !abierta;
  $('t-hist').innerHTML = '<tr><th>Jornada</th><th>Tipo</th><th>Hora</th><th>Ubicación</th><th>Horario</th></tr>' +
    mias.slice(0, 10).map((m) => `<tr><td>${m.fechaJornada}</td><td>${m.tipo}</td><td>${hhmm(new Date(m.ts))}</td><td>${badgeUbi(m.estadoUbicacion)}</td><td>${m.fueraVentana ? '<span class="b warn">Fuera de 07:00–18:00</span>' : m.minTardanza ? `<span class="b warn">Tardanza ${m.minTardanza} min</span>` : '<span class="b ok">Puntual</span>'}</td></tr>`).join('');
}
const badgeUbi = (e) => ({
  DENTRO_DE_ZONA: '<span class="b ok">Dentro de zona</span>',
  FUERA_DE_ZONA: '<span class="b bad">Fuera de zona</span>',
  UBICACION_IMPRECISA: '<span class="b warn">Imprecisa</span>',
  UBICACION_NO_DISPONIBLE: '<span class="b gris">No disponible</span>',
}[e]);

// ---- marcación: cámara + GPS ----
let stream = null, tipoActual = null, fotoData = null, nonce = null, enviando = false;
const dlg = $('dlg');
function cerrarCamara() { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } $('video').srcObject = null; }

async function abrirMarcacion(tipo) {
  tipoActual = tipo; fotoData = null; enviando = false;
  nonce = crypto.randomUUID(); // solicitud única (en el sistema real la emite el servidor con vigencia)
  $('d-titulo').textContent = 'Marcar ' + tipo;
  $('foto').classList.add('hidden'); $('video').classList.remove('hidden'); $('marco').classList.remove('hidden');
  $('d-cap').classList.remove('hidden'); $('d-rep').classList.add('hidden'); $('d-ok').classList.add('hidden');
  $('d-msg').textContent = 'Posiciona tu rostro dentro del marco y toma la foto.';
  dlg.showModal();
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
  const v = $('video'); const w = 480, h = Math.round((w * v.videoHeight) / v.videoWidth) || 640;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.translate(w, 0); ctx.scale(-1, 1); ctx.drawImage(v, 0, 0, w, h);
  fotoData = c.toDataURL('image/jpeg', 0.6); // compresión antes de guardar/enviar
  $('foto').src = fotoData; $('foto').classList.remove('hidden'); $('video').classList.add('hidden'); $('marco').classList.add('hidden');
  $('d-cap').classList.add('hidden'); $('d-rep').classList.remove('hidden'); $('d-ok').classList.remove('hidden');
  $('d-msg').textContent = 'Revisa la foto. Puedes repetirla antes de confirmar.';
}
const obtenerGPS = () => new Promise((res) => {
  if (!navigator.geolocation) return res(null);
  navigator.geolocation.getCurrentPosition(
    (p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, precisionM: Math.round(p.coords.accuracy) }),
    () => res(null), { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
});
async function confirmar() {
  if (enviando || !fotoData) return; // idempotencia: ignora doble toque
  enviando = true; $('d-ok').disabled = true; $('d-msg').textContent = 'Obteniendo ubicación…';
  const gps = await obtenerGPS();
  const ahora = new Date(); const t = trab();
  if (DB.marcaciones.some((m) => m.nonce === nonce)) return; // reintento con la misma solicitud
  const ubi = evaluarUbicacion(gps);
  const tipo = tipoActual;
  const reg = {
    id: 'MRC' + Date.now().toString(36).toUpperCase(), nonce, trabajadorId: t.id, nombres: t.nombres, cargo: t.cargo,
    proyectoId: DB.proyecto.id, tipo, ts: ahora.toISOString(), fechaJornada: fechaJornada(ahora, t, tipo),
    minTardanza: tipo === 'INGRESO' ? tardanza(ahora, t) : 0,
    lat: gps?.lat ?? null, lng: gps?.lng ?? null, precisionM: gps?.precisionM ?? null,
    distM: ubi.dist, estadoUbicacion: ubi.estado,
    fueraVentana: fueraVentana(ahora, t),
    validacion: ubi.estado === 'DENTRO_DE_ZONA' && !fueraVentana(ahora, t) ? 'CONFORME' : 'OBSERVADO', foto: fotoData,
  };
  DB.marcaciones.push(reg);
  if (!guardar()) { // no confirmar si no se pudo guardar la foto
    DB.marcaciones.pop();
    $('d-msg').textContent = 'No se pudo guardar la evidencia (almacenamiento lleno). La marcación NO se confirmó. Borra datos de prueba en el panel.';
    enviando = false; $('d-ok').disabled = false; return;
  }
  cerrarCamara(); dlg.close(); $('d-ok').disabled = false; pintarTrab();
}

// ---- vista admin ----
function pintarAdmin() {
  const f = $('f-fecha').value;
  const del = DB.marcaciones.filter((m) => m.fechaJornada === f).sort((a, b) => a.ts.localeCompare(b.ts));
  const porT = {}; del.forEach((m) => { (porT[m.trabajadorId] ||= []).push(m); });
  const presentes = Object.keys(porT).length;
  const tard = del.filter((m) => m.tipo === 'INGRESO' && m.minTardanza > 0).length;
  const sinSalida = Object.values(porT).filter((a) => a[a.length - 1].tipo === 'INGRESO').length;
  const fuera = del.filter((m) => m.estadoUbicacion !== 'DENTRO_DE_ZONA').length;
  const activos = DB.trabajadores.length;
  const kpi = (n, t) => `<div class="kpi"><b>${n}</b>${t}</div>`;
  $('kpis').innerHTML = kpi(activos, 'Trabajadores activos') + kpi(presentes, 'Presentes') + kpi(activos - presentes, 'Sin marcación (¹)') + kpi(tard, 'Tardanzas') + kpi(sinSalida, 'Marcaciones sin salida') + kpi(fuera, 'Observadas (ubicación)') + kpi(Math.round((presentes / activos) * 100) + '%', '% asistencia (presentes/activos)');
  $('sede-info').textContent = `Sede: ${DB.proyecto.punto.lat.toFixed(5)}, ${DB.proyecto.punto.lng.toFixed(5)} · radio ${DB.proyecto.punto.radioM} m`;
  $('a-tabla').innerHTML = '<tr><th>Trabajador</th><th>Tipo</th><th>Hora</th><th>Ubicación</th><th>Distancia</th><th>Validación</th><th></th></tr>' +
    (del.map((m) => `<tr><td>${m.nombres}</td><td>${m.tipo}</td><td>${hhmm(new Date(m.ts))}</td><td>${badgeUbi(m.estadoUbicacion)}</td><td>${m.distM ?? '—'} m</td><td><span class="b ${m.validacion === 'CONFORME' ? 'ok' : 'warn'}">${m.validacion}</span></td><td><button class="sm sec" data-id="${m.id}">Ver</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">Sin marcaciones en esta fecha.</td></tr>') +
    '<tr><td colspan="7" class="muted">¹ En el sistema real “ausente” solo aplica a quien estaba programado ese día.</td></tr>';
  $('a-tabla').querySelectorAll('button[data-id]').forEach((b) => b.onclick = () => detalle(b.dataset.id));
}
function detalle(id) {
  const m = DB.marcaciones.find((x) => x.id === id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  $('det-c').innerHTML = `<h3 style="margin-top:0">${esc(m.nombres)}</h3>
    <img src="${m.foto}" style="width:100%;border-radius:12px" alt="Evidencia">
    <p>${m.tipo} · ${m.ts} (UTC)<br>Hora Lima: ${hhmm(new Date(m.ts))} · Jornada ${m.fechaJornada}<br>
    Lat/Lng: ${m.lat ?? '—'}, ${m.lng ?? '—'} · precisión ${m.precisionM ?? '—'} m<br>Distancia a la sede: ${m.distM ?? '—'} m<br>${badgeUbi(m.estadoUbicacion)} · ID ${esc(m.id)}</p>`;
  $('det').showModal();
}
function exportarCSV() {
  const cab = ['id', 'trabajadorId', 'nombres', 'tipo', 'ts_utc', 'fechaJornada', 'minTardanza', 'lat', 'lng', 'precisionM', 'distM', 'estadoUbicacion', 'validacion'];
  const celda = (v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }; // evita inyección de fórmulas
  const filas = DB.marcaciones.map((m) => cab.map((k) => celda(k === 'ts_utc' ? m.ts : m[k])).join(','));
  const url = URL.createObjectURL(new Blob(['﻿' + [cab.join(','), ...filas].join('\r\n')], { type: 'text/csv' }));
  Object.assign(document.createElement('a'), { href: url, download: 'marcaciones_prototipo.csv' }).click();
  URL.revokeObjectURL(url);
}

// ---- arranque ----
DB.trabajadores.forEach((t) => $('usuario').add(new Option(t.nombres + (t.finMin <= t.inicioMin ? ' · nocturno' : ''), t.id)));
$('usuario').onchange = (e) => { usuarioId = e.target.value; pintarTrab(); };
$('vista').onchange = (e) => {
  const adm = e.target.value === 'admin';
  $('v-trab').classList.toggle('hidden', adm); $('v-admin').classList.toggle('hidden', !adm);
  adm ? pintarAdmin() : pintarTrab();
};
$('b-ing').onclick = () => abrirMarcacion('INGRESO');
$('b-sal').onclick = () => abrirMarcacion('SALIDA');
$('d-cap').onclick = capturar;
$('d-rep').onclick = () => { fotoData = null; $('foto').classList.add('hidden'); $('video').classList.remove('hidden'); $('marco').classList.remove('hidden'); $('d-cap').classList.remove('hidden'); $('d-rep').classList.add('hidden'); $('d-ok').classList.add('hidden'); };
$('d-ok').onclick = confirmar;
$('d-x').onclick = () => { cerrarCamara(); dlg.close(); };
dlg.addEventListener('close', cerrarCamara);
$('f-fecha').value = fechaLima(new Date()); $('f-fecha').onchange = pintarAdmin;
$('b-csv').onclick = exportarCSV;
$('b-reset').onclick = () => { if (confirm('¿Borrar todas las marcaciones de prueba?')) { DB.marcaciones = []; guardar(); pintarAdmin(); } };
$('b-sede').onclick = async () => {
  const g = await obtenerGPS();
  if (!g) return alert('No se pudo obtener la ubicación.');
  DB.proyecto.punto.lat = g.lat; DB.proyecto.punto.lng = g.lng; guardar(); pintarAdmin();
};
setInterval(() => { $('reloj').textContent = 'Hora Lima: ' + lima(new Date()).toISOString().slice(11, 19); }, 1000);
pintarTrab();
