/*
 * MOTOR DE CÁLCULO
 * Un solo archivo con todas las reglas de la deuda. Lo usan por igual:
 *   - las pantallas (publicar/motor.js)
 *   - el cierre automático (privado/apps-script/Motor.gs, copia idéntica)
 *   - las pruebas (privado/pruebas/motor.test.js)
 * No guarda ni lee nada: recibe configuración y pagos, y devuelve el estado.
 * El saldo nunca se escribe a mano: siempre se recalcula desde los pagos.
 *
 * Todas las fechas son milisegundos. Colombia es UTC-5 todo el año.
 */
var Motor = (function () {
  'use strict';

  var HORA = 3600000;
  var DIA = 24 * HORA;
  var DESFASE = 5 * HORA;
  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
    'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

  /* ---------- Fechas en hora de Colombia ---------- */

  function dos(n) { return (n < 10 ? '0' : '') + n; }

  function partes(ms) {
    var d = new Date(ms - DESFASE);
    return {
      anio: d.getUTCFullYear(), mes: d.getUTCMonth() + 1, dia: d.getUTCDate(),
      hora: d.getUTCHours(), minuto: d.getUTCMinutes(), semana: d.getUTCDay()
    };
  }

  /** Medianoche (u otra hora) de Colombia en milisegundos. Acepta mes 13 = enero siguiente. */
  function fechaCol(anio, mes, dia, hora, minuto) {
    return Date.UTC(anio, mes - 1, dia, hora || 0, minuto || 0) + DESFASE;
  }

  function idDia(ms) {
    var p = partes(ms);
    return p.anio + '-' + dos(p.mes) + '-' + dos(p.dia);
  }

  function inicioDia(ms) {
    var p = partes(ms);
    return fechaCol(p.anio, p.mes, p.dia);
  }

  function desdeId(id) {
    var t = id.split('-').map(Number);
    return fechaCol(t[0], t[1], t[2]);
  }

  function fechaCorta(ms) { var p = partes(ms); return p.dia + ' ' + MESES[p.mes - 1] + ' ' + p.anio; }
  function fechaLarga(ms) {
    var p = partes(ms);
    return DIAS[p.semana] + ' ' + p.dia + ' de ' + MESES_LARGOS[p.mes - 1] + ' de ' + p.anio;
  }
  function fechaHora(ms) {
    var p = partes(ms);
    var h = p.hora % 12 || 12;
    return fechaCorta(ms) + ', ' + h + ':' + dos(p.minuto) + (p.hora < 12 ? ' a. m.' : ' p. m.');
  }

  function pesos(n) {
    var s = String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (n < 0 ? '-$' : '$') + s;
  }

  /* ---------- Periodos ---------- */

  /** Periodo del día 14 al 13 que contiene ese instante. */
  function periodoDe(ms) {
    var p = partes(ms);
    var mes = p.dia >= 14 ? p.mes : p.mes - 1;
    var inicio = fechaCol(p.anio, mes, 14);
    var siguiente = fechaCol(p.anio, mes + 1, 14);
    var lunes = [];
    for (var d = inicio; d < siguiente; d += DIA) {
      if (partes(d).semana === 1) lunes.push(d);
    }
    return { id: idDia(inicio), inicio: inicio, fin: siguiente - 1, siguiente: siguiente, lunes: lunes };
  }

  /** Número de cuota de un lunes: el primer lunes de la deuda es la 1. */
  function numeroCuota(config, lunes) {
    return Math.round((lunes - desdeId(config.fechaInicio)) / (7 * DIA)) + 1;
  }

  /** Porcentaje vigente en un instante. Cambiarlo hoy no altera los cierres pasados. */
  function tasaEn(config, ms) {
    var lista = (config.tasas || []).slice().sort(function (a, b) { return a.desde - b.desde; });
    var valor = 2.5;
    for (var i = 0; i < lista.length; i++) if (i === 0 || lista[i].desde <= ms) valor = lista[i].porcentaje;
    return valor;
  }

  /** Aplica el porcentaje trabajando con enteros, para que no haya errores de decimales. */
  function penalizar(saldo, porcentaje) {
    var centesimas = Math.round(porcentaje * 100);
    return Math.round(saldo * (10000 + centesimas) / 10000);
  }

  /**
   * Periodo al que pertenece un pago: el de la fecha de carga original, nunca el de
   * la aprobación. Si el deudor pagó a tiempo pero cargó tarde, cuenta para el periodo en
   * que cargó, salvo que el acreedor marque "contarlo en el periodo en que pagó".
   */
  function periodoDelPago(pago, ahora) {
    var carga = pago.cargadoEn || ahora;
    if (pago.contarEnPeriodoPago) return periodoDe(pago.fechaPago);
    return periodoDe(Math.max(pago.fechaPago, carga));
  }

  /** ¿El pago suma? Aprobado sí; anomalía no; en revisión, provisionalmente. */
  function cuenta(pago, periodo) {
    if (pago.estado === 'APROBADO') return true;
    if (pago.estado !== 'EN_REVISION') return false;
    // Una corrección enviada después del cierre solo revive el pago cuando el acreedor la aprueba.
    return !pago.corregidoEn || pago.corregidoEn <= periodo.fin;
  }

  /* ---------- Cálculo principal ---------- */

  /**
   * config: { deudaInicial, cuota, fechaInicio:'AAAA-MM-DD', tasas:[{desde, porcentaje}] }
   * pagos:  [{ id, monto, fechaPago, cargadoEn, corregidoEn, estado, contarEnPeriodoPago }]
   */
  function calcular(config, pagos, ahora) {
    var cuota = config.cuota;
    var actual = periodoDe(Math.max(ahora, desdeId(config.fechaInicio)));
    var porPeriodo = {};
    var lista = pagos.map(function (p) {
      var per = periodoDelPago(p, ahora);
      var copia = {};
      for (var k in p) copia[k] = p[k];
      copia.periodoId = per.id;
      copia.cuenta = cuenta(p, per);
      (porPeriodo[per.id] = porPeriodo[per.id] || []).push(copia);
      return copia;
    });

    var saldo = config.deudaInicial;   // puede quedar negativo: saldo a favor
    var enRevision = 0, aprobado = 0, nAbono = 0, nPeriodo = 0;
    var cierres = [], resumen = null;
    var per = periodoDe(desdeId(config.fechaInicio));

    for (;;) {
      nPeriodo++;
      var saldoInicio = Math.max(0, saldo);
      var exigido = Math.min(per.lunes.length * cuota, saldoInicio);
      var pagado = 0, pagadoAprobado = 0;
      var suyos = (porPeriodo[per.id] || []).sort(function (a, b) {
        return a.fechaPago - b.fechaPago || String(a.id).localeCompare(String(b.id));
      });
      suyos.forEach(function (p) {
        p.periodoNumero = nPeriodo;
        if (!p.cuenta) return;
        saldo -= p.monto;
        pagado += p.monto;
        if (p.estado === 'APROBADO') {
          aprobado += p.monto;
          pagadoAprobado += p.monto;
          nAbono++;
          p.numero = nAbono;
          p.restantes = Math.max(0, Math.ceil((saldo + enRevision) / cuota));
          p.codigo = 'A' + tres(nAbono) + '_P' + tres(nPeriodo) + '_' +
            idDia(p.fechaPago).split('-').reverse().join('-') + '_R' + tres(p.restantes);
        } else {
          enRevision += p.monto;
        }
      });

      var r = {
        id: per.id, numero: nPeriodo, inicio: per.inicio, fin: per.fin, lunes: per.lunes,
        saldoInicio: saldoInicio,
        cuotasExigidas: Math.ceil(exigido / cuota), montoExigido: exigido,
        pagado: pagado, pagadoAprobado: pagadoAprobado,
        montoFaltante: Math.max(0, exigido - pagado)
      };
      r.cuotasFaltantes = Math.ceil(r.montoFaltante / cuota);
      r.cuotasPagadas = r.cuotasExigidas - r.cuotasFaltantes;

      if (per.id === actual.id) { resumen = r; break; }

      r.saldoAntes = Math.max(0, saldo);
      r.porcentaje = tasaEn(config, per.fin);
      r.penalizacion = 0;
      if (r.montoFaltante > 0 && saldo > 0) {
        var nuevo = penalizar(saldo, r.porcentaje);
        r.penalizacion = nuevo - saldo;
        saldo = nuevo;
      }
      r.saldoDespues = Math.max(0, saldo);
      r.cuotasRestantes = Math.ceil(r.saldoDespues / cuota);
      r.provisional = suyos.some(function (p) { return p.estado === 'EN_REVISION'; });
      cierres.push(r);
      per = periodoDe(per.siguiente);
    }

    // Lo que está en revisión evita la penalización, pero no baja el saldo hasta aprobarse.
    var confirmado = Math.max(0, saldo + enRevision);
    var restantes = Math.ceil(confirmado / cuota);
    var hoy = inicioDia(ahora);
    resumen.vencidas = resumen.lunes.filter(function (l, i) {
      return l < hoy && resumen.pagado < Math.min(cuota * (i + 1), resumen.montoExigido);
    }).length;
    resumen.diasParaCierre = Math.round((inicioDia(resumen.fin) - hoy) / DIA);

    return {
      saldo: confirmado,
      saldoProvisional: Math.max(0, saldo),
      aFavor: Math.max(0, -(saldo + enRevision)),
      totalAbonado: aprobado,
      enRevision: enRevision,
      totalPenalizado: cierres.reduce(function (s, c) { return s + c.penalizacion; }, 0),
      cuotasRestantes: restantes,
      ultimaCuota: confirmado === 0 ? 0 : (confirmado % cuota || cuota),
      fechaFinal: fechaFinal(resumen, restantes, cuota, hoy),
      porcentaje: tasaEn(config, ahora),
      siCierraHoy: resumen.montoFaltante > 0 ? penalizar(Math.max(0, saldo), tasaEn(config, ahora)) : null,
      periodo: resumen,
      cierres: cierres,
      pagos: lista.sort(function (a, b) { return b.fechaPago - a.fechaPago; })
    };
  }

  function tres(n) { return ('00' + n).slice(-3); }

  /** Último lunes si de aquí en adelante paga una cuota cada semana. */
  function fechaFinal(periodo, restantes, cuota, hoy) {
    if (restantes === 0) return null;
    var cubiertos = Math.min(periodo.lunes.length, Math.floor(periodo.pagadoAprobado / cuota));
    var primero = cubiertos < periodo.lunes.length
      ? periodo.lunes[cubiertos]
      : periodoDe(periodo.fin + 1).lunes[0];
    var ultimo = primero + (restantes - 1) * 7 * DIA;
    return Math.max(ultimo, hoy);
  }

  /** ¿La cuota de ese lunes ya está pagada dentro de su periodo? */
  function lunesCubierto(config, estado, lunes) {
    var i = estado.periodo.lunes.indexOf(lunes);
    if (i < 0) return false;
    return estado.periodo.pagado >= Math.min(config.cuota * (i + 1), estado.periodo.montoExigido);
  }

  /* ---------- Mensajes ---------- */

  function cuotasTexto(n) { return n + (n === 1 ? ' cuota' : ' cuotas'); }

  function mensaje(tipo, config, estado, dato) {
    var n = config.nombreDeudor || 'amigo';
    var a = config.nombreAcreedor || 'el administrador';
    var p = estado.periodo;
    var url = config.urlApp ? '\n\n' + config.urlApp : '';
    var num;
    switch (tipo) {
      case 'domingo':
        num = numeroCuota(config, dato);
        return {
          asunto: 'Se aproxima la cuota número ' + num,
          texto: 'Hola, ' + n + '. Se aproxima la cuota número ' + num + ', ¡ánimo, vamos! ' +
            'Ya has abonado ' + pesos(estado.totalAbonado) + ' y te quedan ' +
            cuotasTexto(estado.cuotasRestantes) + '.' + url
        };
      case 'lunes':
        num = numeroCuota(config, dato);
        return {
          asunto: 'Hoy vence la cuota número ' + num,
          texto: 'Hola, ' + n + '. Hoy lunes vence la cuota número ' + num + ', por ' +
            pesos(Math.min(config.cuota, estado.saldo)) + '. Cuando pagues, sube el comprobante a la aplicación.' + url
        };
      case 'cierre':
        return {
          asunto: (p.diasParaCierre === 0 ? 'Hoy cierra' : p.diasParaCierre === 1 ? 'Mañana cierra' :
            'En ' + p.diasParaCierre + ' días cierra') + ' el periodo y faltan ' + pesos(p.montoFaltante),
          texto: 'Hola, ' + n + '. El periodo cierra el ' + fechaLarga(p.fin) + ' a las 11:59 p. m. y faltan ' +
            cuotasTexto(p.cuotasFaltantes) + ' (' + pesos(p.montoFaltante) + '). ' +
            'Puedes ponerte al día con un solo pago. Recuerda subir el comprobante antes del cierre: si no, el saldo pasaría de ' +
            pesos(estado.saldoProvisional) + ' a ' + pesos(estado.siCierraHoy) + '.' + url
        };
      case 'anomalia':
        return {
          asunto: 'Revisa el comprobante de ' + pesos(dato.monto),
          texto: 'Hola, ' + n + '. ' + a + ' encontró una anomalía en el pago de ' + pesos(dato.monto) + ' del ' +
            fechaCorta(dato.fechaPago) + ' (ref. ' + dato.referencia + '): "' + (dato.comentario || '') + '". ' +
            'Entra a la aplicación, corrígelo y vuelve a enviarlo.' + url
        };
      case 'aprobado':
        return {
          asunto: 'Pago de ' + pesos(dato.monto) + ' aprobado',
          texto: 'Hola, ' + n + '. ' + a + ' aprobó tu pago de ' + pesos(dato.monto) + ' (ref. ' + dato.referencia +
            '). Saldo actual: ' + pesos(estado.saldo) + '. Cuotas restantes: ' + estado.cuotasRestantes + '.' + url
        };
      case 'penalizacion':
        return {
          asunto: 'El periodo cerró con cuotas pendientes',
          texto: 'Hola, ' + n + '. El periodo que terminó el ' + fechaCorta(dato.fin) + ' cerró con ' +
            cuotasTexto(dato.cuotasFaltantes) + ' sin pagar. Se aplicó el ' + String(dato.porcentaje).replace('.', ',') +
            ' %: el saldo pasó de ' + pesos(dato.saldoAntes) + ' a ' + pesos(dato.saldoDespues) + ' (' +
            cuotasTexto(dato.cuotasRestantes) + ' de ' + pesos(config.cuota) + '). El nuevo periodo empieza sin cuotas atrasadas.' + url
        };
      case 'recalculo':
        return {
          asunto: 'Se recalculó el periodo que cerró el ' + fechaCorta(dato.fin),
          texto: 'Hola, ' + n + '. Tras revisar un comprobante, el periodo que cerró el ' + fechaCorta(dato.fin) +
            ' se recalculó. Penalización de ese periodo: ' + pesos(dato.penalizacion) + '. Saldo actual de la deuda: ' +
            pesos(estado.saldo) + '.' + url
        };
      case 'saldada':
        return {
          asunto: '¡Deuda saldada!',
          texto: 'Hola, ' + n + '. ¡Lo lograste! La deuda quedó en ceros. Gracias por cumplir.' + url
        };
      case 'nuevo':
        return {
          asunto: n + (dato.corregidoEn ? ' corrigió un comprobante de ' : ' subió un comprobante de ') + pesos(dato.monto),
          texto: n + ' registró un pago de ' + pesos(dato.monto) + ' hecho el ' + fechaHora(dato.fechaPago) +
            ' (ref. ' + dato.referencia + '). Está esperando tu revisión.' + url
        };
    }
    throw new Error('Mensaje desconocido: ' + tipo);
  }

  /* ---------- Qué avisos tocan ahora ---------- */

  /**
   * Devuelve los avisos que corresponden a este momento. Cada uno trae una clave única;
   * quien los envía guarda la clave y no la repite.
   */
  function avisosDelMomento(config, estado, ahora) {
    var h = partes(ahora), hoy = inicioDia(ahora), salida = [];
    var RECIENTE = 3 * DIA;
    function agregar(clave, destino, tipo, dato) {
      var m = mensaje(tipo, config, estado, dato);
      salida.push({ clave: clave, destino: destino, tipo: tipo, asunto: m.asunto, texto: m.texto });
    }

    estado.pagos.forEach(function (p) {
      if (p.estado === 'EN_REVISION') {
        var envio = p.corregidoEn || p.cargadoEn;
        if (envio && ahora - envio < RECIENTE) agregar('nuevo:' + p.id + ':' + envio, 'acreedor', 'nuevo', p);
      }
    });

    // Al deudor no se le escribe de noche: lo que ocurra entonces sale a las 7 a. m.
    if (h.hora < 7 || h.hora >= 21) return salida;

    estado.pagos.forEach(function (p) {
      if (!p.revisadoEn || ahora - p.revisadoEn > RECIENTE) return;
      if (p.estado === 'ANOMALIA') agregar('anomalia:' + p.id + ':' + p.revisadoEn, 'deudor', 'anomalia', p);
      if (p.estado === 'APROBADO' && !p.cargadoPorAdmin) agregar('aprobado:' + p.id + ':' + p.revisadoEn, 'deudor', 'aprobado', p);
    });
    estado.cierres.forEach(function (c) {
      if (c.penalizacion > 0 && ahora - c.fin < RECIENTE) agregar('penalizacion:' + c.id, 'deudor', 'penalizacion', c);
    });

    if (estado.saldo === 0) {
      agregar('saldada', 'deudor', 'saldada');
      return salida;
    }
    if (estado.saldoProvisional === 0) return salida;

    if (h.semana === 0 && h.hora >= 18 && !lunesCubierto(config, estado, hoy + DIA)) {
      agregar('domingo:' + idDia(hoy), 'deudor', 'domingo', hoy + DIA);
    }
    if (h.semana === 1 && h.hora >= 8 && hoy >= desdeId(config.fechaInicio) && !lunesCubierto(config, estado, hoy)) {
      agregar('lunes:' + idDia(hoy), 'deudor', 'lunes', hoy);
    }
    var d = estado.periodo.diasParaCierre;
    if ((d === 3 || d === 1) && h.hora >= 8 && estado.periodo.montoFaltante > 0) {
      agregar('cierre' + d + ':' + estado.periodo.id, 'deudor', 'cierre');
    }
    return salida;
  }

  return {
    DIA: DIA, HORA: HORA,
    calcular: calcular, periodoDe: periodoDe, penalizar: penalizar, tasaEn: tasaEn,
    numeroCuota: numeroCuota, lunesCubierto: lunesCubierto,
    mensaje: mensaje, avisosDelMomento: avisosDelMomento,
    fechaCol: fechaCol, partes: partes, idDia: idDia, inicioDia: inicioDia, desdeId: desdeId,
    fechaCorta: fechaCorta, fechaLarga: fechaLarga, fechaHora: fechaHora, pesos: pesos
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Motor;
