/* Finanzas Personales – tarjetas de crédito: resúmenes mensuales, lectura de PDF y asignación de cada consumo a una cuenta. */
'use strict';

/* ======================= Lectura del resumen (sin interfaz) ======================= */
const MESES_CORTOS = { ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, jun: 6, jul: 7, ago: 8, aug: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12, dec: 12 };
const RE_IMPORTE = /-?\(?\$?\s?\d{1,3}(?:\.\d{3})*,\d{2}\)?-?|-?\$?\s?\d+,\d{2}-?/g;
const RE_FECHA_NUM = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/;
const RE_FECHA_TXT = /^(\d{1,2})[-/. ]+([A-Za-zÁÉÍÓÚáéíóú]{3,10})\.?[-/. ]+(\d{2,4})\b/;
const RE_FECHA_CORTA = /^(\d{1,2})[-/](\d{1,2})\b(?![-/.]\d)/;
const RE_NO_ITEM = /saldo anterior|saldo actual|su pago|pago en pesos|pago en d[oó]lares|pago m[ií]nimo|total (de )?consumos|total a pagar|subtotal|l[ií]mite de compra|l[ií]mite de cr[eé]dito|tasa nominal|\bt\.?n\.?a\b|\bt\.?e\.?a\b|\bc\.?f\.?t\b|pr[oó]ximo (cierre|vencimiento)|cierre anterior|vencimiento anterior/i;
const RE_IMPUESTO = /impuesto|rentas|direcci[oó]n ?general|municipalidad|muni ?c[oó]rdoba|automotor|inmobiliario|afip|\barca\b|i\.?v\.?a\b|percep|sellos|iibb|ingresos brutos|\bdb\.? ?rg|\brg ?\d{3,4}|ley ?\d{5}|pais\b|ganancias|retenci[oó]n/i;
const RE_CARGO = /comisi[oó]n|inter[eé]s|cargo por|mantenimiento de cuenta|renovaci[oó]n anual|seguro de vida|punitorio|financiaci[oó]n/i;
const RE_SERVICIO = /ecogas|gas cent|aguas|epec|mutual|paramoun|netflix|spotify|disney|hbo|\bmax\b|amazon prime|prime video|paramount|star\+|youtube|google|apple\.com|icloud|microsoft|adobe|chatgpt|openai|personal|movistar|claro|telecom|fibertel|telecentro|edenor|edesur|edelap|metrogas|naturgy|camuzzi|aysa|\babl\b|seguro|\bosde\b|swiss medical|galeno|medif[eé]|omint|cablevisi|directv|flow\b|gimnasio|megatlon|sport ?club|colegio|universidad|cuota social|expensas/i;

function fechaDe(d, m, y, anioRef) {
  let mes = Number(m);
  if (Number.isNaN(mes)) mes = MESES_CORTOS[String(m).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').slice(0, 3)] || 0;
  let anio = y ? Number(y) : anioRef;
  if (anio < 100) anio += 2000;
  const dia = Number(d);
  if (!mes || mes > 12 || !dia || dia > 31 || !anio) return '';
  return `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}
function leerFechaInicial(texto, anioRef) {
  let r = texto.match(RE_FECHA_NUM);
  if (r) return { fecha: fechaDe(r[1], r[2], r[3], anioRef), largo: r[0].length };
  r = texto.match(RE_FECHA_TXT);
  if (r) { const f = fechaDe(r[1], r[2], r[3], anioRef); if (f) return { fecha: f, largo: r[0].length }; }
  r = texto.match(RE_FECHA_CORTA);
  if (r) return { fecha: fechaDe(r[1], r[2], '', anioRef), largo: r[0].length };
  return null;
}
// Busca una fecha en cualquier formato dentro de un texto (para cierre y vencimiento).
function fechaEnTexto(t, anioRef) {
  const m = t.match(/(\d{1,2})[-/. ]+(\d{1,2}|[A-Za-zÁÉÍÓÚáéíóú]{3,10})\.?[-/. ]+(\d{2,4})/);
  return m ? fechaDe(m[1], m[2], m[3], anioRef) : '';
}

// Clave para recordar la cuenta asignada a un comercio (sin números, cuotas ni signos).
function claveComercio(desc) {
  return String(desc || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/C\.?\s?\d{1,2}\/\d{1,2}/g, ' ').replace(/[^A-Z ]+/g, ' ')
    .split(/\s+/).filter(w => w.length > 1).slice(0, 4).join(' ').slice(0, 40);
}
function categoriaSugerida(desc, reglas) {
  const k = claveComercio(desc);
  if (reglas && reglas[k]) return reglas[k];
  if (RE_IMPUESTO.test(desc)) return 'Impuestos';
  if (RE_CARGO.test(desc)) return 'Cargos bancarios';
  if (RE_SERVICIO.test(desc)) return 'Servicios';
  return 'Consumo';
}

/* Interpreta las líneas de texto de un resumen.
   lineas: [{ texto, partes: [{ s, x, x2 }] }] en orden de lectura.
   Devuelve { items, cierre, vencimiento, totalARS, totalUSD, anio }. */
function interpretarResumen(lineas, opciones = {}) {
  const reglas = opciones.reglas || {};
  const todo = lineas.map(l => l.texto).join('\n');
  // Año de referencia: el del vencimiento o cierre si se encuentra; si no, el actual.
  let anio = Number(String(opciones.anio || new Date().getFullYear()));
  let vencimiento = '', cierre = '', totalARS = '', totalUSD = '';
  const omitir = new Set(); // renglones de la cabecera que no son consumos
  const RE_FECHA_GLOBAL = /\b\d{1,2}([-/.])\d{1,2}\1\d{2,4}\b(?![.,]\d)|\b\d{1,2}[-/. ][A-Za-zÁÉÍÓÚáéíóú]{3,10}\.?[-/. ]\d{2,4}\b/g;
  /* Cabecera en dos renglones (BBVA): "CIERRE ACTUAL  VENCIMIENTO ACTUAL  SALDO ACTUAL $  SALDO ACTUAL U$S  PAGO MÍNIMO $"
     y debajo "29-Oct-26  11-Nov-26  223.568,36  26,79  20.403,00". Los valores se asignan en el orden de los títulos. */
  lineas.forEach((l, i) => {
    const t = l.texto;
    if (vencimiento || !/cierre actual/i.test(t) || !/vencimiento actual/i.test(t)) return;
    for (let j = i + 1; j <= i + 2 && j < lineas.length; j++) {
      const v = lineas[j].texto;
      const fechas = (v.match(RE_FECHA_GLOBAL) || []).map(x => fechaEnTexto(x, anio)).filter(Boolean);
      if (fechas.length < 2) continue;
      const iC = t.search(/cierre actual/i), iV = t.search(/vencimiento actual/i);
      [cierre, vencimiento] = iC < iV ? [fechas[0], fechas[1]] : [fechas[1], fechas[0]];
      const sinFechas = v.replace(RE_FECHA_GLOBAL, ' ');
      const imps = (sinFechas.match(RE_IMPORTE) || []).map(x => Math.abs(parseMonto(x)));
      const titulos = (t.match(/saldo actual \$|saldo actual u\$s|pago m[ií]nimo/gi) || []).map(x => x.toLowerCase());
      titulos.forEach((tt, k) => {
        if (imps[k] == null) return;
        if (/u\$s/.test(tt)) totalUSD = imps[k]; else if (/saldo/.test(tt)) totalARS = imps[k];
      });
      omitir.add(j);
      break;
    }
  });
  if (!vencimiento) {
    const v = todo.match(/total a pagar es\s*\$?\s*(-?[\d.]*\d,\d{2})[^]{0,40}?vence el\s+(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)/i);
    if (v) {
      totalARS = Math.abs(parseMonto(v[1]));
      const [d, m, a] = v[2].split('/');
      vencimiento = fechaDe(d, m, a || '', anio);
      const c = todo.match(/resumen actual cerr[oó] el\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/i);
      if (c) {
        cierre = fechaDe(c[1], c[2], c[3] || '', anio);
        if (cierre > vencimiento) cierre = fechaDe(c[1], c[2], '', anio - 1); // cierre de diciembre con vencimiento en enero
      }
    }
  }
  if (!vencimiento) {
    // Formato en un renglón ("Vencimiento: 05/11/26"). Se descartan "vencimiento anterior" y "próximo vencimiento".
    for (const m of todo.matchAll(/(pr[oó]ximo\s+)?vencimiento(\s+actual|\s+anterior)?\s*:?\s*([^\n]{0,30})/gi)) {
      if (m[1] || /anterior/i.test(m[2] || '')) continue;
      const f = fechaEnTexto(m[3], anio); if (f) { vencimiento = f; break; }
    }
    for (const m of todo.matchAll(/(pr[oó]ximo\s+)?cierre(\s+actual|\s+anterior)?\s*:?\s*([^\n]{0,30})/gi)) {
      if (m[1] || /anterior/i.test(m[2] || '')) continue;
      const f = fechaEnTexto(m[3], anio); if (f) { cierre = f; break; }
    }
  }
  if (vencimiento) anio = Number(vencimiento.slice(0, 4));
  else if (cierre) anio = Number(cierre.slice(0, 4));
  if (totalARS === '' && totalUSD === '') {
    const sal = todo.match(/saldo actual[^\n]*\d,\d{2}[^\n]*/i) || todo.match(/total a pagar[^\n]*/i);
    if (sal) {
      const imps = sal[0].match(RE_IMPORTE) || [];
      if (imps[0]) totalARS = Math.abs(parseMonto(imps[0]));
      if (imps[1]) totalUSD = Math.abs(parseMonto(imps[1]));
    }
  }

  // Columnas de pesos y dólares, si el resumen tiene encabezado con ambas.
  let colPesos = null, colDolares = null;
  for (const l of lineas) {
    const p = (l.partes || []).find(x => /^\s*pesos\s*$/i.test(x.s) || /\bpesos\b/i.test(x.s));
    const d = (l.partes || []).find(x => /d[oó]lares|u\$s|\busd\b/i.test(x.s));
    if (p && d && p !== d) { colPesos = (p.x + p.x2) / 2; colDolares = (d.x + d.x2) / 2; }
  }

  const items = [];
  const cierreMes = (cierre || vencimiento || `${anio}-12-31`);
  // Titular de los consumos: BBVA los agrupa en secciones "Consumos <Nombre Apellido>", una por titular.
  let titularActual = '', pendiente = null, fin = false;
  for (const [nl, l] of lineas.entries()) {
    const texto = l.texto.replace(/\s+/g, ' ').trim();
    // Desde los textos legales no hay más consumos.
    if (/^(informaci[oó]n\s+(legal|referencias)|legales y avisos|informaci[oó]n legal)|referencias:\s*tn:/i.test(texto)) fin = true;
    if (fin) continue;
    const tit = texto.match(/^(.+?),\s*(titular|adicional)$/i);
    if (tit) { titularActual = titularDe(tit[1]) || capitalizar(tit[1].toLowerCase()); continue; }
    const sec = texto.match(/^(?:detalle de\s+)?consumos\s+(?!del\b|de la\b|en\b)(?:tarjeta de cr[eé]dito de\s+)?(.+)$/i);
    if (sec && !/\d/.test(sec[1])) { titularActual = titularDe(sec[1]) || capitalizar(sec[1].toLowerCase()); continue; }
    if (/^(impuestos, cargos|sus pagos|pagos y ajustes)/i.test(texto)) { titularActual = ''; continue; }
    if (!texto || RE_NO_ITEM.test(texto) || omitir.has(nl)) continue;
    // Un renglón con dos o más fechas es de la cabecera (cierres y vencimientos), no un consumo.
    if ((texto.match(RE_FECHA_GLOBAL) || []).length >= 2) continue;
    let f = leerFechaInicial(texto, anio);
    const tieneImporte = (texto.match(RE_IMPORTE) || []).length > 0;
    // "Otros cargos" (IVA, sellos): no son de un titular.
    if (/^otros\b/i.test(texto)) titularActual = '';
    // Consumo en dos renglones: fecha y concepto arriba ("04/07/26 NOTA DE CREDITO SOLICITADA POR COMERCIO"), importe abajo.
    // También un impuesto cuyo importe está uno o dos renglones más abajo ("IVA Operaciones..." / "(Base Imponible ...) 4.044,33").
    if (!tieneImporte) {
      if (texto.length < 90 && (f || RE_IMPUESTO.test(texto))) pendiente = { f, nl, texto: f ? texto.slice(f.largo) : texto.replace(/^otros\s+/i, '') };
      continue;
    }
    let prefijo = '';
    const vigente = pendiente && nl - pendiente.nl <= 2;
    if (!f && vigente) { f = pendiente.f; prefijo = pendiente.texto.trim() + ' '; }
    const conPendiente = !!prefijo;
    pendiente = null;
    const sinFecha = !f && (conPendiente || ((RE_IMPUESTO.test(texto) || RE_CARGO.test(texto)) && texto.length < 70));
    if (!f && !sinFecha) continue;
    // Importes al final de la línea (los números sin coma decimal, como cupones, no se toman).
    const resto = prefijo + (f && !prefijo ? texto.slice(f.largo) : texto);
    // Se descartan porcentajes (por ejemplo, la alícuota de una percepción).
    const encontrados = [...resto.matchAll(RE_IMPORTE)].filter(m => !/^\s*%/.test(resto.slice(m.index + m[0].length)));
    if (!encontrados.length) continue;
    // La descripción termina donde empiezan los importes finales.
    let corte = encontrados[0].index;
    const finales = [];
    for (let i = encontrados.length - 1; i >= 0; i--) {
      const m = encontrados[i];
      const despues = resto.slice(m.index + m[0].length, i === encontrados.length - 1 ? undefined : encontrados[i + 1].index).trim();
      if (despues && i < encontrados.length - 1) break;
      if (i === encontrados.length - 1 && resto.slice(m.index + m[0].length).trim().length > 3) break;
      finales.unshift(m); corte = m.index;
      // En renglones de impuestos sin fecha, el importe anterior suele ser la base del cálculo: sólo vale el último.
      if (finales.length === 2 || sinFecha) break;
    }
    if (!finales.length) continue;
    // En líneas de impuestos sin fecha, porcentajes y bases imponibles quedan en la descripción.
    let desc = resto.slice(0, corte).replace(/\s{2,}/g, ' ').trim();
    let cuota = '';
    const mc = desc.match(/(?:C\.?\s?|cuota\s*)(\d{1,2})\s?\/\s?(\d{1,2})/i) || desc.match(/\b(\d{2})\/(\d{2})\b/);
    if (mc && Number(mc[1]) <= Number(mc[2])) { cuota = `${Number(mc[1])}/${Number(mc[2])}`; desc = desc.replace(mc[0], ' '); }
    desc = desc.replace(/(?:^|\s)(?:NX\s+(?:Virtual|Visa|Master(?:card)?|Amex)|Naranja X)\s+\d{3,7}(?=\s)/gi, ' ').replace(/^(?:NX\s+(?:Virtual|Visa|Master(?:card)?|Amex)|Naranja X)\s+/i, '').replace(/\(base imponible[^)]*\)/i, ' ')
      .replace(/\(\s*-?[\d.,]+\s*\)/g, ' ').replace(/\b\d{5,}\b\*?/g, ' ').replace(/^[*\-\s]+/, '').replace(/\s{2,}/g, ' ').trim();
    desc = desc.replace(/\s+0?1$/, ''); // Naranja X: plan "01" = compra en un pago
    if (!desc) desc = 'Consumo';
    const esUSD = /\busd\b|u\$s|d[oó]lar/i.test(texto);
    finales.forEach((m, k) => {
      const valor = parseMonto(m[0]);
      if (!valor) return;
      let moneda = 'ARS';
      if (colPesos != null && colDolares != null && l.partes) {
        const parte = [...l.partes].reverse().find(p => p.s.includes(m[0].replace(/^-?\(?\$?\s?/, '').replace(/\)?-?$/, '')));
        if (parte) { const c = (parte.x + parte.x2) / 2; moneda = Math.abs(c - colDolares) < Math.abs(c - colPesos) ? 'USD' : 'ARS'; }
        else if (finales.length === 2) moneda = k === 1 ? 'USD' : 'ARS';
      } else if (finales.length === 2) moneda = k === 1 ? 'USD' : 'ARS';
      else if (esUSD) moneda = 'USD';
      items.push({
        id: uid(), fecha: f ? f.fecha : '', descripcion: desc, cuota, monto: redondear(valor), moneda,
        categoria: categoriaSugerida(desc, reglas), excluido: false, titular: titularActual
      });
    });
  }
  // Fechas de consumos posteriores al cierre corresponden al año anterior (resúmenes de enero con consumos de diciembre).
  items.forEach(i => { if (i.fecha && i.fecha > sumarDias(cierreMes, 40)) i.fecha = `${Number(i.fecha.slice(0, 4)) - 1}${i.fecha.slice(4)}`; });
  return { items: depurarItems(items, reglas), cierre, vencimiento, totalARS, totalUSD, anio };
}

/* Correcciones sobre los consumos leídos (también se aplican a resúmenes ya guardados):
   - "GOOGLE *YouTube USD 6,79" con importe 6,79: el consumo es en dólares y se quita "USD 6,79" de la descripción.
   - Renglones sin fecha que repiten uno con fecha (algunos bancos listan los impuestos en el cuadro de totales y en el detalle).
   - Consumos que quedaron en "Consumo" por defecto y que ahora se reconocen como impuestos o servicios.
   Devuelve una lista nueva; no modifica la recibida. */
const RE_USD_EN_DESC = /\s*(?:USD|U\$S)\s*(\d[\d.,]*)\s*$/i;
function depurarItems(items, reglas = {}) {
  const out = items.map(i => {
    const x = { ...i };
    const m = String(x.descripcion || '').match(RE_USD_EN_DESC);
    if (m) {
      const enDesc = parseMonto(m[1]);
      if (Math.abs(Math.abs(enDesc) - Math.abs(num(x.monto))) < 0.005) {
        x.moneda = 'USD';
        x.descripcion = x.descripcion.slice(0, m.index).trim() || x.descripcion;
      }
    }
    if (x.categoria === 'Consumo' && !reglas[claveComercio(x.descripcion)]) {
      const sug = categoriaSugerida(x.descripcion, reglas);
      if (sug !== 'Consumo') x.categoria = sug;
    }
    return x;
  });
  const conFecha = new Set(out.filter(i => i.fecha).map(i => `${claveComercio(i.descripcion)}|${num(i.monto).toFixed(2)}`));
  return out.filter(i => i.fecha || !conFecha.has(`${claveComercio(i.descripcion)}|${num(i.monto).toFixed(2)}`));
}
// Aplica las correcciones a los resúmenes guardados con versiones anteriores. Devuelve la cantidad de resúmenes corregidos.
function corregirResumenesGuardados() {
  const reglas = reglasMapa();
  let n = 0;
  for (const r of vigentes('resumenes')) {
    const nuevos = depurarItems(r.items || [], reglas);
    // En la versión 1.0 el campo "Dólar para pagar" se confundía con el total en dólares.
    const tcMal = num(r.tipoCambio) && Math.abs(num(r.tipoCambio) - num(r.totalUSD)) < 0.005;
    if (tcMal || JSON.stringify(nuevos) !== JSON.stringify(r.items || [])) {
      guardarRegistro('resumenes', { ...r, items: nuevos, ...(tcMal ? { tipoCambio: '' } : {}) }); n++;
    }
  }
  return n;
}

/* Extrae las líneas de texto de un PDF con pdf.js, agrupando los fragmentos por renglón. */
async function lineasDePDF(archivo, pedirClave) {
  if (!window.pdfjsLib) throw new Error('No se pudo cargar el lector de PDF.');
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
  const tarea = pdfjsLib.getDocument({ data: new Uint8Array(await archivo.arrayBuffer()) });
  // Algunos bancos protegen el resumen con clave (por ejemplo, el DNI del titular).
  tarea.onPassword = (actualizar, motivo) => {
    const clave = pedirClave(motivo === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
    if (clave == null) { tarea.destroy(); return; }
    actualizar(clave);
  };
  const pdf = await tarea.promise;
  const lineas = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const pagina = await pdf.getPage(n);
    const { items } = await pagina.getTextContent();
    const renglones = [];
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5], alto = Math.abs(it.transform[3]) || 8;
      let r = renglones.find(g => Math.abs(g.y - y) <= Math.max(2, alto * 0.35));
      if (!r) { r = { y, partes: [] }; renglones.push(r); }
      r.partes.push({ s: it.str, x, x2: x + (it.width || it.str.length * alto * 0.5), alto });
    }
    renglones.sort((a, b) => b.y - a.y);
    for (const r of renglones) {
      r.partes.sort((a, b) => a.x - b.x);
      let texto = '', fin = null;
      for (const p of r.partes) {
        if (fin != null) texto += p.x - fin > p.alto * 0.25 ? (p.x - fin > p.alto * 1.5 ? '   ' : ' ') : '';
        texto += p.s; fin = p.x2;
      }
      // Algunos PDF de BBVA pegan caracteres extraños antes de la fecha ("Ëijjz¶gÌ26-Nov-26 ..."): se quitan.
      lineas.push({ texto: texto.replace(/^[^\s\d]+(?=\d{1,2}[-/.](?:\d{1,2}|[A-Za-z]{3}))/, ''), partes: r.partes });
    }
  }
  return lineas;
}

/* ======================= Interfaz ======================= */
const reglasMapa = () => Object.fromEntries(vigentes('reglas').map(r => [r.id, r.categoria]));
// Recuerda la cuenta elegida para cada comercio, para sugerirla en los próximos resúmenes.
function aprenderReglas(items) {
  const actuales = reglasMapa();
  for (const i of items) {
    const k = claveComercio(i.descripcion);
    if (!k || !i.categoria || i.excluido) continue;
    if (actuales[k] === i.categoria) continue;
    const sugerida = categoriaSugerida(i.descripcion, {});
    if (!actuales[k] && sugerida === i.categoria) continue; // no hace falta recordar lo que ya se deduce
    guardarRegistro('reglas', { id: k, categoria: i.categoria });
    actuales[k] = i.categoria;
  }
}

let mesTarjetas = mesActual();
function renderTarjetas() {
  seccion = 'tarjetas';
  setHeader('Tarjetas de crédito');
  const tarjetas = vigentes('tarjetas');
  const res = resumenesMes(mesTarjetas);
  const cats = { ARS: {}, USD: {} };
  res.forEach(r => r.items.filter(i => !i.excluido).forEach(i => {
    const dest = cats[i.moneda === 'USD' ? 'USD' : 'ARS'], c = i.categoria || 'Sin asignar';
    dest[c] = (dest[c] || 0) + num(i.monto);
  }));
  const ordenar = o => Object.entries(o).sort((a, b) => b[1] - a[1]);
  const ultimos = vigentes('resumenes').filter(r => r.mes !== mesTarjetas).sort((a, b) => b.mes.localeCompare(a.mes)).slice(0, 8);
  const filaRes = r => {
    const sinCat = r.items.filter(i => !i.excluido && !i.categoria).length;
    return `<button class="doc-item" data-res="${esc(r.id)}">
      <div class="info"><div class="name">${esc(nombreTarjeta(r.tarjetaId))}</div>
        <div class="sub">${capitalizar(nombreMes(r.mes))} · vence ${fmtFecha(r.vencimiento)} · ${r.items.filter(i => !i.excluido).length} consumo(s)</div></div>
      <div class="importe"><b>${esc(textoPagoResumen(r))}</b>${r.pagado ? pill('Pagado') : sinCat ? pill(sinCat + ' sin cuenta', 'warn') : pill('A pagar', 'neutral')}</div>
    </button>`;
  };
  view.innerHTML = `
    <div class="mes-nav">
      <button class="icon-btn" id="t-ant" aria-label="Mes anterior">&lsaquo;</button>
      <h2>${esc(capitalizar(nombreMes(mesTarjetas)))}</h2>
      <button class="icon-btn" id="t-sig" aria-label="Mes siguiente">&rsaquo;</button>
    </div>
    ${textoPeriodo(mesTarjetas) ? `<p class="hint periodo">${esc(textoPeriodo(mesTarjetas))}</p>` : ''}
    <p class="hint" style="text-align:center">Cada resumen se asigna al mes en que se paga (fecha de pago o, si no se conoce, de vencimiento).</p>
    ${tarjetas.length ? '' : `<div class="card"><p style="margin-top:0">Primero agregue sus tarjetas (por ejemplo: "Visa Galicia" o "Mastercard Santander").</p></div>`}
    <div class="actions">
      <button class="btn primary" id="t-importar">Importar resumen PDF</button>
      <button class="btn" id="t-manual">Cargar a mano</button>
    </div>
    <input type="file" id="t-archivo" accept="application/pdf,.pdf" hidden>
    ${res.length ? res.map(filaRes).join('') : '<p class="hint vacio-lista">No hay resúmenes cargados para este mes.</p>'}
    ${Object.keys(cats.ARS).length || Object.keys(cats.USD).length ? `<div class="card"><h2>Consumos del mes por cuenta</h2>
      ${Object.keys(cats.ARS).length ? barrasCategorias(ordenar(cats.ARS)) : ''}
      ${Object.keys(cats.USD).length ? `<p class="moneda-titulo">En dólares</p>${barrasCategorias(ordenar(cats.USD), 'USD')}` : ''}</div>` : ''}
    <div class="card">
      <div class="row-between"><h2 style="margin:0">Mis tarjetas</h2><button class="btn chico" id="t-nueva">+ Tarjeta</button></div>
      ${tarjetas.map(t => `<button class="fila-simple" data-tar="${esc(t.id)}"><span>${esc(t.nombre)}</span><small>${t.diaVenc ? 'vence el día ' + esc(t.diaVenc) : ''}</small></button>`).join('') || '<p class="hint" style="margin:10px 0 0">Sin tarjetas.</p>'}
    </div>
    ${ultimos.length ? `<div class="seccion-titulo"><h2>Resúmenes de otros meses</h2></div>${ultimos.map(filaRes).join('')}` : ''}`;
  $('#t-ant').onclick = () => { mesTarjetas = sumarMeses(mesTarjetas, -1); renderTarjetas(); };
  $('#t-sig').onclick = () => { mesTarjetas = sumarMeses(mesTarjetas, 1); renderTarjetas(); };
  $('#t-nueva').onclick = () => renderTarjeta(null, renderTarjetas);
  $('#t-manual').onclick = () => nuevoResumen(mesTarjetas, renderTarjetas);
  $('#t-importar').onclick = () => { if (!vigentes('tarjetas').length) { renderTarjeta(null, renderTarjetas); toast('Primero agregue la tarjeta.', 3000); return; } $('#t-archivo').click(); };
  $('#t-archivo').onchange = e => { const f = e.target.files[0]; if (f) importarPDF(f, renderTarjetas); };
  view.querySelectorAll('[data-res]').forEach(b => (b.onclick = () => renderResumen(b.dataset.res, renderTarjetas)));
  view.querySelectorAll('[data-tar]').forEach(b => (b.onclick = () => renderTarjeta(b.dataset.tar, renderTarjetas)));
}

function renderTarjeta(id, volver) {
  const t = id ? buscar('tarjetas', id) : { id: uid(), nombre: '', diaVenc: '' };
  setHeader(id ? 'Tarjeta' : 'Nueva tarjeta', volver);
  view.innerHTML = `
    <form class="card" id="fedit" novalidate>
      <div class="form-row"><label for="tj-nombre">Nombre</label>
        <input class="field" id="tj-nombre" value="${esc(t.nombre)}" placeholder="Por ejemplo: Visa Galicia" autocomplete="off"><div class="error" id="err-nombre"></div></div>
      <div class="form-row"><label for="tj-dia">Día habitual de vencimiento <span class="hint">(opcional)</span></label>
        <input class="field" id="tj-dia" type="number" inputmode="numeric" min="1" max="31" value="${esc(t.diaVenc)}"></div>
      <button class="btn primary" type="submit">Guardar</button>
      ${id ? '<button class="btn danger" type="button" id="tj-borrar" style="margin-top:10px">Eliminar tarjeta</button>' : ''}
    </form>`;
  $('#fedit').onsubmit = e => {
    e.preventDefault();
    const nombre = $('#tj-nombre').value.trim();
    if (!nombre) { $('#err-nombre').textContent = 'Ingrese el nombre.'; return; }
    guardarRegistro('tarjetas', { ...t, nombre, diaVenc: $('#tj-dia').value });
    save(); toast('Guardado.'); volver();
  };
  if ($('#tj-borrar')) $('#tj-borrar').onclick = () => {
    const n = vigentes('resumenes').filter(r => r.tarjetaId === id).length;
    if (!confirm(n ? `La tarjeta tiene ${n} resumen(es). Se conservan, pero la tarjeta deja de figurar en la lista. ¿Eliminarla?` : '¿Eliminar la tarjeta?')) return;
    borrarRegistro('tarjetas', id); save(); volver();
  };
}

function resumenVacio(mes, tarjetaId) {
  const t = buscar('tarjetas', tarjetaId) || {};
  return { id: uid(), tarjetaId, mes, cierre: '', vencimiento: t.diaVenc ? fechaEnMes(mes, t.diaVenc) : '', totalARS: '', totalUSD: '',
    montoPago: '', montoPagoUSD: '', pagado: false, items: [], archivo: '' };
}
function nuevoResumen(mes, volver) {
  const tarjetas = vigentes('tarjetas');
  if (!tarjetas.length) { toast('Primero agregue la tarjeta.', 3000); renderTarjeta(null, volver); return; }
  renderResumen(null, volver, resumenVacio(mes, tarjetas[0].id));
}

/* Importa un resumen en PDF: lee el texto, propone los consumos y abre la pantalla para revisarlos y asignar cuentas. */
async function importarPDF(archivo, volver) {
  toast('Leyendo el PDF…', 4000);
  try {
    const lineas = await lineasDePDF(archivo, incorrecta => prompt(incorrecta ? 'Clave incorrecta. Ingrese nuevamente la clave del PDF:' : 'El PDF está protegido. Ingrese la clave (en muchos bancos es el DNI del titular):'));
    const r = interpretarResumen(lineas, { reglas: reglasMapa() });
    const mes = mesDeFecha(r.vencimiento) || mesTarjetas;
    // Tarjeta sugerida: la que aparece nombrada en el texto, o la primera.
    const texto = lineas.map(l => l.texto).join(' ').toLowerCase();
    const tarjetas = vigentes('tarjetas');
    // Se elige la tarjeta cuyo nombre coincide más con el texto; la marca (Visa, Mastercard, Amex) pesa más que el banco.
    const MARCAS = ['visa', 'master', 'mastercard', 'amex', 'american', 'cabal', 'naranja'];
    const puntaje = t => t.nombre.toLowerCase().split(/\s+/).filter(w => w.length > 3)
      .reduce((s, w) => s + (texto.includes(w) ? (MARCAS.some(m => w.startsWith(m)) ? 10 : 1) : 0), 0)
      - (MARCAS.some(m => t.nombre.toLowerCase().includes(m) && !texto.includes(m)) ? 20 : 0);
    const tarjeta = [...tarjetas].sort((a, b) => puntaje(b) - puntaje(a))[0];
    const res = { ...resumenVacio(mes, tarjeta.id), cierre: r.cierre, vencimiento: r.vencimiento || resumenVacio(mes, tarjeta.id).vencimiento,
      totalARS: r.totalARS, totalUSD: r.totalUSD, items: r.items, archivo: archivo.name };
    if (!r.items.length) toast('No se reconocieron consumos en el PDF. Puede cargarlos a mano o enviar el resumen para adaptar la lectura a ese formato.', 8000);
    else toast(`Se encontraron ${r.items.length} consumo(s). Revise y asigne las cuentas.`, 4000);
    renderResumen(null, volver, res, lineas);
  } catch (e) {
    toast(e && e.name === 'PasswordException' ? 'No se pudo abrir el PDF sin la clave.' : 'No se pudo leer el PDF: ' + (e.message || e), 8000);
  }
}

let filtroItems = 'todos';
/* Pantalla del resumen: datos generales y lista de consumos con su cuenta. Si "borrador" viene dado, todavía no está guardado. */
function renderResumen(id, volver, borrador, lineasPDF) {
  const guardado = id ? buscar('resumenes', id) : null;
  if (id && !guardado) return volver();
  const r = borrador || JSON.parse(JSON.stringify(guardado));
  const esNuevo = !guardado;
  let cats = db.config.categorias;

  function pintar() {
    cats = db.config.categorias; // puede haber cuentas nuevas creadas desde esta pantalla
    const activos = r.items.filter(i => !i.excluido);
    const sumaARS = activos.filter(i => i.moneda !== 'USD').reduce((s, i) => s + num(i.monto), 0);
    const sumaUSD = activos.filter(i => i.moneda === 'USD').reduce((s, i) => s + num(i.monto), 0);
    const porCat = { ARS: {}, USD: {} };
    activos.forEach(i => { const d = porCat[i.moneda === 'USD' ? 'USD' : 'ARS'], c = i.categoria || 'Sin asignar'; d[c] = (d[c] || 0) + num(i.monto); });
    const ordenar = o => Object.entries(o).sort((a, b) => b[1] - a[1]);
    const sinCat = activos.filter(i => !i.categoria).length;
    const visibles = r.items.map((i, k) => ({ i, k })).filter(({ i }) =>
      filtroItems === 'todos' ? true : filtroItems === 'sin' ? !i.categoria && !i.excluido
        : filtroItems.startsWith('tit:') ? (i.titular || 'Sin identificar') === filtroItems.slice(4) && !i.excluido
        : i.categoria === filtroItems && !i.excluido);
    const porTit = { ARS: {}, USD: {} };
    activos.forEach(i => { const d = porTit[i.moneda === 'USD' ? 'USD' : 'ARS'], k = i.titular || 'Sin identificar'; d[k] = (d[k] || 0) + num(i.monto); });
    const nombresTit = [...new Set(activos.map(i => i.titular || 'Sin identificar'))];
    setHeader(esNuevo ? 'Nuevo resumen' : 'Resumen de tarjeta', () => {
      if (esNuevo && r.items.length && !confirm('El resumen no está guardado. ¿Salir sin guardar?')) return;
      volver();
    });
    view.innerHTML = `
      <form class="card" id="fres" novalidate>
        ${r.archivo ? `<p class="hint" style="margin-top:0">Leído de: <b>${esc(r.archivo)}</b>. Verifique los datos con el resumen.</p>` : ''}
        <div class="grid2">
          <div class="form-row"><label for="r-tarjeta">Tarjeta</label>
            <select class="field" id="r-tarjeta">${opciones(vigentes('tarjetas').map(t => [t.id, t.nombre]).concat(buscar('tarjetas', r.tarjetaId) ? [] : [[r.tarjetaId, nombreTarjeta(r.tarjetaId)]]), r.tarjetaId)}</select></div>
          <div class="form-row"><label for="r-mes">Mes en que se paga</label>
            <input class="field" id="r-mes" type="month" value="${esc(r.mes)}"></div>
          <div class="form-row"><label for="r-cierre">Cierre</label><input class="field" id="r-cierre" type="date" value="${esc(r.cierre)}"></div>
          <div class="form-row"><label for="r-vto">Vencimiento</label><input class="field" id="r-vto" type="date" value="${esc(r.vencimiento)}"></div>
          <div class="form-row"><label for="r-tars">Total en pesos</label>${campoMonto('r-tars', r.totalARS)}</div>
          <div class="form-row"><label for="r-tusd">Total en dólares</label>${campoMonto('r-tusd', r.totalUSD)}</div>
          <div class="form-row"><label for="r-pago">A pagar en pesos</label>${campoMonto('r-pago', r.montoPago, `placeholder="${esc(textoMontoEditable(pagoResumen({ ...r, montoPago: '' }, 'ARS')))} (total)"`)}</div>
          <div class="form-row"><label for="r-pago-usd">A pagar en dólares</label>${campoMonto('r-pago-usd', r.montoPagoUSD, `placeholder="${esc(textoMontoEditable(pagoResumen({ ...r, montoPagoUSD: '' }, 'USD')))} (total)"`)}</div>
        </div>
        <label class="check"><input type="checkbox" id="r-pagado" ${r.pagado ? 'checked' : ''}> Ya está pagado</label>
        <p class="hint" style="margin:6px 0 0">Los pesos se pagan desde la cuenta en pesos y los dólares desde la cuenta en dólares, sin convertir. Si un monto a pagar queda vacío, se usa el total de esa moneda. En la pantalla del mes, cada pago sale del banco en la fecha de vencimiento.</p>
      </form>

      <div class="card">
        <h2>Consumos por cuenta</h2>
        ${Object.keys(porCat.ARS).length ? barrasCategorias(ordenar(porCat.ARS)) : ''}
        ${Object.keys(porCat.USD).length ? `<p class="moneda-titulo">En dólares</p>${barrasCategorias(ordenar(porCat.USD), 'USD')}` : ''}
        ${!activos.length ? '<p class="hint">Sin consumos.</p>' : ''}
        <p class="hint" style="margin:10px 0 0">Suma de consumos: ${$$(sumaARS, true)}${sumaUSD ? ' + ' + usd(sumaUSD) : ''}.
          ${num(r.totalARS) && Math.abs(sumaARS - num(r.totalARS)) >= 1 ? `Diferencia con el total en pesos: ${$$(num(r.totalARS) - sumaARS, true)} (puede ser saldo anterior, pagos o renglones no reconocidos).` : ''}</p>
      </div>

      ${nombresTit.length > 1 || (nombresTit[0] && nombresTit[0] !== 'Sin identificar') ? `<div class="card">
        <h2>Consumos por titular</h2>
        ${Object.keys(porTit.ARS).length ? barrasCategorias(ordenar(porTit.ARS)) : ''}
        ${Object.keys(porTit.USD).length ? `<p class="moneda-titulo">En dólares</p>${barrasCategorias(ordenar(porTit.USD), 'USD')}` : ''}
      </div>` : ''}
      <div class="seccion-titulo"><h2>Consumos (${activos.length})</h2><button class="btn chico" id="r-add">+ Consumo</button></div>
      <div class="chips filtro">
        ${[['todos', 'Todos'], ['sin', `Sin cuenta${sinCat ? ' (' + sinCat + ')' : ''}`], ...cats.map(c => [c, c]),
          ...(nombresTit.length > 1 ? nombresTit.map(n => ['tit:' + n, n]) : [])].map(([v, l]) =>
          `<button type="button" class="chip ${filtroItems === v ? 'on' : ''}" data-filtro="${esc(v)}">${esc(l)}</button>`).join('')}
      </div>
      ${sinCat ? `<div class="masivo"><span>Asignar los ${sinCat} sin cuenta a:</span>${cats.map(c => `<button type="button" class="chip" data-masivo="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
      <div id="items">${visibles.map(({ i, k }) => `
        <div class="item ${i.excluido ? 'excluido' : ''}" data-k="${k}">
          <div class="item-cab">
            <div class="info"><div class="name">${esc(i.descripcion)}${i.cuota ? ` <span class="hint">cuota ${esc(i.cuota)}</span>` : ''}</div>
              <div class="sub">${fmtFecha(i.fecha)}${i.titular ? ' · ' + esc(i.titular) : ''}${i.excluido ? ' · no se cuenta' : ''}</div></div>
            <b class="${num(i.monto) < 0 ? 'pos' : ''}">${esc(monto(i.monto, i.moneda))}</b>
            <button type="button" class="icon-btn mini" data-editar="${k}" aria-label="Editar consumo">&#9998;</button>
          </div>
          ${i.excluido ? '' : `<div class="cats">${cats.map(c => `<button type="button" class="${i.categoria === c ? 'on' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}<button type="button" data-cat-nueva>+ Nueva</button></div>`}
        </div>`).join('') || '<p class="hint vacio-lista">No hay consumos en esta vista.</p>'}</div>

      <div class="barra-guardar">
        <button class="btn primary" id="r-guardar">${esNuevo ? 'Guardar resumen' : 'Guardar cambios'}</button>
        ${esNuevo ? '' : '<button class="btn danger" id="r-borrar">Eliminar</button>'}
      </div>
      ${lineasPDF ? `<details class="card"><summary>Texto leído del PDF (para revisar)</summary><pre class="texto-pdf">${esc(lineasPDF.map(l => l.texto).join('\n'))}</pre></details>` : ''}`;

    const leerCabecera = () => {
      r.tarjetaId = $('#r-tarjeta').value; r.mes = $('#r-mes').value || r.mes; r.cierre = $('#r-cierre').value; r.vencimiento = $('#r-vto').value;
      const v = k => { const n = leerMonto(k); return Number.isNaN(n) ? '' : n; };
      r.totalARS = v('r-tars'); r.totalUSD = v('r-tusd'); r.montoPago = v('r-pago'); r.montoPagoUSD = v('r-pago-usd'); r.pagado = $('#r-pagado').checked;
    };
    $('#r-vto').onchange = () => { if ($('#r-vto').value) $('#r-mes').value = mesDeFecha($('#r-vto').value); };
    view.querySelectorAll('[data-filtro]').forEach(b => (b.onclick = () => { leerCabecera(); filtroItems = b.dataset.filtro; pintar(); }));
    view.querySelectorAll('[data-masivo]').forEach(b => (b.onclick = () => {
      leerCabecera(); r.items.forEach(i => { if (!i.excluido && !i.categoria) i.categoria = b.dataset.masivo; }); pintar();
    }));
    view.querySelectorAll('.item [data-cat-nueva]').forEach(b => (b.onclick = () => {
      const n = pedirCuentaNueva();
      if (!n) return;
      leerCabecera(); r.items[b.closest('.item').dataset.k].categoria = n; pintar();
    }));
    view.querySelectorAll('.item [data-cat]').forEach(b => (b.onclick = () => {
      const it = r.items[b.closest('.item').dataset.k];
      it.categoria = b.dataset.cat;
      b.parentNode.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    }));
    view.querySelectorAll('[data-editar]').forEach(b => (b.onclick = () => { leerCabecera(); editarItem(Number(b.dataset.editar)); }));
    $('#r-add').onclick = () => { leerCabecera(); r.items.unshift({ id: uid(), fecha: r.cierre || hoy(), descripcion: '', cuota: '', monto: '', moneda: 'ARS', categoria: 'Consumo', excluido: false }); editarItem(0, true); };
    $('#r-guardar').onclick = () => {
      leerCabecera();
      if (!r.tarjetaId || !buscar('tarjetas', r.tarjetaId) && esNuevo) { toast('Elija la tarjeta.'); return; }
      // El mismo resumen: misma tarjeta y mismo mes, o cierres cercanos (por si el anterior tenía mal leído el vencimiento).
      const cerca = (a, b, d) => a && b && Math.abs(diasEntre(a, b)) <= d;
      const duplicado = esNuevo && vigentes('resumenes').find(x => x.tarjetaId === r.tarjetaId &&
        (x.mes === r.mes || cerca(x.cierre, r.cierre, 10) || cerca(x.vencimiento, r.vencimiento, 10) || (x.archivo && x.archivo === r.archivo)));
      let aGuardar = r;
      if (duplicado) {
        if (confirm(`Ya hay un resumen de ${nombreTarjeta(r.tarjetaId)} para ${nombreMes(r.mes)}. ¿Reemplazarlo por este? Se conservan las cuentas asignadas a cada consumo y el estado del pago.`)) {
          // Cada consumo nuevo toma la cuenta elegida antes para el mismo consumo (fecha, importe y comercio).
          const clave = i => `${i.fecha}|${num(i.monto).toFixed(2)}|${claveComercio(i.descripcion)}`;
          const previos = new Map((duplicado.items || []).map(i => [clave(i), i]));
          r.items.forEach(i => { const p = previos.get(clave(i)); if (p) { i.categoria = p.categoria; i.excluido = p.excluido; } });
          aGuardar = { ...r, id: duplicado.id, pagado: duplicado.pagado || r.pagado, fechaPago: duplicado.fechaPago || '',
            mes: mesDeFecha(duplicado.fechaPago || r.vencimiento) || r.mes, montoPago: r.montoPago || duplicado.montoPago || '', montoPagoUSD: r.montoPagoUSD || duplicado.montoPagoUSD || '' };
        } else if (!confirm('¿Guardarlo como un resumen adicional?')) return;
      }
      aprenderReglas(r.items);
      guardarRegistro('resumenes', tomarPagoSinResumen(aGuardar));
      save(); toast('Resumen guardado.');
      mesTarjetas = r.mes; filtroItems = 'todos';
      volver();
    };
    if ($('#r-borrar')) $('#r-borrar').onclick = () => {
      if (!confirm('¿Eliminar este resumen con todos sus consumos?')) return;
      borrarRegistro('resumenes', r.id); save(); toast('Eliminado.'); volver();
    };
  }

  // Edición de un consumo en una ventana superpuesta.
  function editarItem(k, nuevo) {
    const i = r.items[k];
    const capa = document.createElement('div');
    capa.className = 'modal-capa';
    capa.innerHTML = `<form class="modal" novalidate>
      <h2>${nuevo ? 'Nuevo consumo' : 'Consumo'}</h2>
      <div class="form-row"><label for="i-desc">Descripción</label><input class="field" id="i-desc" value="${esc(i.descripcion)}" autocomplete="off"></div>
      <div class="grid2">
        <div class="form-row"><label for="i-fecha">Fecha</label><input class="field" id="i-fecha" type="date" value="${esc(i.fecha)}"></div>
        <div class="form-row"><label for="i-cuota">Cuota</label><input class="field" id="i-cuota" value="${esc(i.cuota)}" placeholder="3/6" autocomplete="off"></div>
        <div class="form-row"><label for="i-monto">Importe</label>${campoMonto('i-monto', i.monto)}</div>
        <div class="form-row"><label for="i-mon">Moneda</label><select class="field" id="i-mon">${opciones([['ARS', 'Pesos'], ['USD', 'Dólares']], i.moneda)}</select></div>
      </div>
      <div class="form-row"><label for="i-cat">Cuenta</label><select class="field" id="i-cat">${opciones(cats, i.categoria, 'Sin asignar')}</select></div>
      <label class="check"><input type="checkbox" id="i-excl" ${i.excluido ? 'checked' : ''}> No contar este renglón (por ejemplo, un pago o un saldo anterior)</label>
      <div class="error" id="i-err"></div>
      <div class="actions" style="margin:12px 0 0">
        <button type="button" class="btn danger" id="i-borrar">Quitar</button>
        <button type="submit" class="btn primary">Aceptar</button>
      </div></form>`;
    document.body.appendChild(capa);
    const cerrar = () => { capa.remove(); pintar(); };
    capa.querySelector('#i-borrar').onclick = () => { r.items.splice(k, 1); cerrar(); };
    capa.onclick = e => { if (e.target === capa) { if (nuevo && !i.descripcion && !i.monto) r.items.splice(k, 1); cerrar(); } };
    capa.querySelector('form').onsubmit = e => {
      e.preventDefault();
      const imp = leerMonto('i-monto', true);
      if (Number.isNaN(imp)) { capa.querySelector('#i-err').textContent = 'Revise el importe.'; return; }
      Object.assign(i, { descripcion: capa.querySelector('#i-desc').value.trim() || 'Consumo', fecha: capa.querySelector('#i-fecha').value,
        cuota: capa.querySelector('#i-cuota').value.trim(), monto: imp, moneda: capa.querySelector('#i-mon').value,
        categoria: capa.querySelector('#i-cat').value, excluido: capa.querySelector('#i-excl').checked });
      cerrar();
    };
  }
  pintar();
}
