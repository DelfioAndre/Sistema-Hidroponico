// ══════════════════════════════════════════════════════════════════
// SISTEMA NFT — Dashboard Firebase
// Ficheiro app.js completo — todas as funções incluídas
// ══════════════════════════════════════════════════════════════════

// ── CREDENCIAIS FIREBASE ──────────────────────────────────────────
// Substitua pela sua API Key real (Firebase Console → Configurações do projeto → Geral → Os seus apps)
const FB_API_KEY = "AIzaSyD-lfrEElCMTxDoQLLJWLcndA4MZaf5xo4";
const FB_DB_URL  = "https://sistema-hidroponico-92e17-default-rtdb.europe-west1.firebasedatabase.app";
const FB_PATH    = "sistema";
const HISTORICO_DIAS = 7;
const HISTORICO_JANELA_MS = HISTORICO_DIAS * 24 * 60 * 60 * 1000;

// MQTT via WebSocket seguro. Preencher com os dados do broker (ex.: HiveMQ Cloud).
// O endpoint WSS costuma usar a porta 8884 e o caminho /mqtt; confirmar no painel do broker.

const MQTT_WS_URL = "wss://broker.freemqtt.com:8084/mqtt";
const MQTT_USER = "freemqtt";
const MQTT_PASSWORD = "public";
const MQTT_BASE = "nft/prototipo-atlas-7f3a92";


// ══════════════════════════════════════════════════════════════════
// ESTADO GLOBAL
// ══════════════════════════════════════════════════════════════════
let historico = [];
let historicoSistema = [];
let historicoFiltrado = [];
let historicoVisiveis = 200;
let firebaseHistoricoIds = new Set();
let firebaseHistoricoRenderTimeout = null;
let totalRegistos = 0;
let dbRef = null;
let firebaseConnected = false;
let firebaseConnecting = false;
let firebaseListenersAttached = false;
let firebaseRetryTimeout = null;
let mqttClient = null;
let mqttConnected = false;
let mqttLastState = null;
let esp32Online = false;
let ultimoEstadoAlarme = false;
let leiturasCriticasConsecutivas = 0;
let leiturasSemAlarmeConsecutivas = 0;
const LEITURAS_PARA_CONFIRMAR_ALARME = 2;
let estadoBotaoAlarmeAtivo = false;
let alarmeSilenciado = false;
let pedidoSilenciarAlarme = false;
let ultimoEstadoBomba = null;
let estadoBombaESP32 = null;
let pedidoBombaPendente = null;
let pedidoEstacaoPendente = null;
let smsTestInProgress = false;
let intervaloLeituraSegundos = 10;
let gsmStatusAtual = null;
const gsmRelatorios = new Map();

let SP = {
  ph_min: 5.6, ph_max: 6.0, ph_crit_l: 5.0, ph_crit_h: 7.5,
  ec_min: 1.2, ec_max: 1.8, ec_crit_l: 0.5, ec_crit_h: 3.0,
  t_max: 24, t_crit: 30,
  t_dose_ph: 3, t_dose_ec: 5
};

const estacoesConfig = {
  'Primavera': {
    setpoints: { ph_min: 5.6, ph_max: 6.0, ph_crit_l: 5.0, ph_crit_h: 7.5, ec_min: 1.2, ec_max: 1.8, ec_crit_l: 0.5, ec_crit_h: 3.0, t_max: 24, t_crit: 30, t_dose_ph: 3, t_dose_ec: 5 },
    periodos: ['06:00', '12:00', '18:00'], duracaoIrrigacao: 15
  },
  'Verão': {
    setpoints: { ph_min: 5.8, ph_max: 6.2, ph_crit_l: 5.2, ph_crit_h: 7.2, ec_min: 1.4, ec_max: 1.9, ec_crit_l: 0.7, ec_crit_h: 2.8, t_max: 25, t_crit: 30, t_dose_ph: 3, t_dose_ec: 5 },
    periodos: ['05:30', '11:30', '17:30'], duracaoIrrigacao: 20
  },
  'Outono': {
    setpoints: { ph_min: 5.5, ph_max: 5.9, ph_crit_l: 4.8, ph_crit_h: 7.0, ec_min: 1.1, ec_max: 1.7, ec_crit_l: 0.6, ec_crit_h: 2.7, t_max: 23, t_crit: 29, t_dose_ph: 3, t_dose_ec: 5 },
    periodos: ['07:00', '13:00', '19:00'], duracaoIrrigacao: 18
  },
  'Inverno': {
    setpoints: { ph_min: 5.7, ph_max: 6.1, ph_crit_l: 5.1, ph_crit_h: 7.4, ec_min: 1.3, ec_max: 1.8, ec_crit_l: 0.6, ec_crit_h: 3.0, t_max: 22, t_crit: 28, t_dose_ph: 3, t_dose_ec: 5 },
    periodos: ['08:00', '14:00', '20:00'], duracaoIrrigacao: 22
  }
};

let estacaoActiva = 'Primavera';

// ══════════════════════════════════════════════════════════════════
// NAVEGAÇÃO ENTRE SEPARADORES
// ══════════════════════════════════════════════════════════════════
function irPara(id, el) {
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  const sec = document.getElementById('sec-' + id);
  if (sec) sec.classList.add('active');
  if (el) el.classList.add('active');
}

// ══════════════════════════════════════════════════════════════════
// GRÁFICOS
// ══════════════════════════════════════════════════════════════════
const MAX_PTS = 50;
let gLabels = [], gPH = [], gEC = [], gTemp = [], gTimestamps = [];
const CORES_GRAFICOS = {
  ph: '#2E8B57',
  ec: '#168A9B',
  temperatura: '#A87532',
  grelha: 'rgba(36, 75, 58, 0.13)',
  grelhaPrincipal: 'rgba(36, 75, 58, 0.28)',
  texto: '#29483A'
};
const ESTILO_GRELHA = {
  color: contexto => contexto.tick.value === 0 ? CORES_GRAFICOS.grelhaPrincipal : CORES_GRAFICOS.grelha,
  lineWidth: contexto => contexto.tick.value === 0 ? 1.4 : 0.8,
  borderColor: 'rgba(36, 75, 58, 0.28)',
  borderWidth: 0
};
const ESTILO_NUMEROS = { family: "'Segoe UI', sans-serif", size: 11, weight: '600' };

const cfgBase = (label, color, data, yMin, yMax, yStep) => ({
  type: 'line',
  data: {
    labels: gLabels,
    datasets: [{
      label, data,
      borderColor: color, backgroundColor: color + '26',
      borderWidth: 2.5, pointRadius: 2.5, pointHoverRadius: 5,
      pointBackgroundColor: '#FFFFFF', pointBorderColor: color, pointBorderWidth: 2,
      tension: 0.32, fill: true,
    }]
  },
  options: {
    responsive: true, maintainAspectRatio: false,
    animation: { duration: 300 },
    plugins: { legend: { display: false } },
    scales: {
      x: {
        grid: { display: false },
        ticks: { maxTicksLimit: 8, minRotation: 45, maxRotation: 45, padding: 6, font: { ...ESTILO_NUMEROS, size: 10 }, color: CORES_GRAFICOS.texto }
      },
      y: {
        min: yMin, max: yMax,
        grid: { ...ESTILO_GRELHA, drawTicks: true, tickLength: 4 },
        ticks: { stepSize: yStep, padding: 8, font: ESTILO_NUMEROS, color: CORES_GRAFICOS.texto }
      }
    }
  }
});

const gPHChart   = new Chart(document.getElementById('g-ph'),   cfgBase('pH', CORES_GRAFICOS.ph, gPH, 0, 14, 2));
const gECChart   = new Chart(document.getElementById('g-ec'),   cfgBase('EC', CORES_GRAFICOS.ec, gEC, 0, 5, 1));
const gTempChart = new Chart(document.getElementById('g-temp'), cfgBase('T°C', CORES_GRAFICOS.temperatura, gTemp, 10, 40, 10));

const gGeralChart = new Chart(document.getElementById('g-geral'), {
  type: 'line',
  data: {
    labels: gLabels,
    datasets: [
      { label: 'pH/14', data: gPH.map(v => v / 14 * 100), borderColor: CORES_GRAFICOS.ph, backgroundColor: CORES_GRAFICOS.ph + '26', borderWidth: 2.5, pointRadius: 1.5, pointHoverRadius: 4, pointBackgroundColor: '#FFFFFF', pointBorderColor: CORES_GRAFICOS.ph, pointBorderWidth: 1.5, tension: .32, fill: true },
      { label: 'EC/5',  data: gEC.map(v => v / 5 * 100),  borderColor: CORES_GRAFICOS.ec, backgroundColor: CORES_GRAFICOS.ec + '26', borderWidth: 2.5, pointRadius: 1.5, pointHoverRadius: 4, pointBackgroundColor: '#FFFFFF', pointBorderColor: CORES_GRAFICOS.ec, pointBorderWidth: 1.5, tension: .32, fill: true },
    ]
  },
  options: {
    responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
    plugins: { legend: { position: 'bottom', labels: { font: { size: 11 } } } },
    scales: {
      x: {
        grid: { display: false },
        ticks: { maxTicksLimit: 8, minRotation: 45, maxRotation: 45, padding: 6, font: { ...ESTILO_NUMEROS, size: 10 }, color: CORES_GRAFICOS.texto }
      },
      y: {
        min: 0, max: 100,
        grid: { ...ESTILO_GRELHA, drawTicks: true, tickLength: 4 },
        ticks: { padding: 8, font: ESTILO_NUMEROS, color: CORES_GRAFICOS.texto, callback: v => v + '%' }
      }
    }
  }
});

function adicionarPontoGrafico(ph, ec, temp, ts) {
  const indiceExistente = gTimestamps.indexOf(ts);
  if (indiceExistente >= 0) return;

  const indice = gTimestamps.findIndex(timestamp => timestamp > ts);
  const posicao = indice < 0 ? gTimestamps.length : indice;
  const hora = new Date(ts).toLocaleTimeString('pt', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  gTimestamps.splice(posicao, 0, ts);
  gLabels.splice(posicao, 0, hora);
  gPH.splice(posicao, 0, ph);
  gEC.splice(posicao, 0, ec);
  gTemp.splice(posicao, 0, temp);
  if (gLabels.length > MAX_PTS) {
    gTimestamps.shift(); gLabels.shift(); gPH.shift(); gEC.shift(); gTemp.shift();
  }
  gGeralChart.data.datasets[0].data = gPH.map(v => +(v / 14 * 100).toFixed(1));
  gGeralChart.data.datasets[1].data = gEC.map(v => +(v / 5 * 100).toFixed(1));
  gPHChart.update(); gECChart.update(); gTempChart.update(); gGeralChart.update();
}

function actualizarGraficos(ph, ec, temp, ts) {
  adicionarPontoGrafico(ph, ec, temp, ts);
}

// ══════════════════════════════════════════════════════════════════
// ACTUALIZAÇÃO DE ESTADOS
// ══════════════════════════════════════════════════════════════════
function avaliarEstadoParametro(val, min, max, critL, critH) {
  if (val < critL || val > critH) return 'critico';
  if (val < min || val > max) return 'atencao';
  return 'normal';
}

function analisarAlarmes(ph, ec, temp) {
  const sensoresInvalidos = [];
  const phValido = Number.isFinite(ph) && ph >= 0 && ph <= 14;
  const ecValido = Number.isFinite(ec) && ec >= 0 && ec <= 20;
  const tempValida = Number.isFinite(temp) && temp >= -50 && temp <= 100;

  if (!phValido) sensoresInvalidos.push('pH');
  if (!ecValido) sensoresInvalidos.push('EC');
  if (!tempValida) sensoresInvalidos.push('temperatura');

  const estados = {
    ph: phValido ? avaliarEstadoParametro(ph, SP.ph_min, SP.ph_max, SP.ph_crit_l, SP.ph_crit_h) : 'invalido',
    ec: ecValido ? avaliarEstadoParametro(ec, SP.ec_min, SP.ec_max, SP.ec_crit_l, SP.ec_crit_h) : 'invalido',
    temp: tempValida ? avaliarEstadoParametro(temp, 18, SP.t_max, 0, SP.t_crit) : 'invalido'
  };
  const critico = estados.ph === 'critico' || estados.ec === 'critico' || estados.temp === 'critico';
  const atencao = estados.ph === 'atencao' || estados.ec === 'atencao' || estados.temp === 'atencao';

  return {
    sensoresInvalidos,
    estados,
    candidatoCritico: critico,
    nivel: sensoresInvalidos.length ? 'sensor' : critico ? 'critico' : atencao ? 'atencao' : 'normal'
  };
}

function confirmarAlarmeCritico(candidatoCritico) {
  if (candidatoCritico) {
    leiturasCriticasConsecutivas += 1;
    leiturasSemAlarmeConsecutivas = 0;
  } else {
    leiturasSemAlarmeConsecutivas += 1;
    leiturasCriticasConsecutivas = 0;
  }

  if (!ultimoEstadoAlarme && leiturasCriticasConsecutivas >= LEITURAS_PARA_CONFIRMAR_ALARME) {
    ultimoEstadoAlarme = true;
  } else if (ultimoEstadoAlarme && leiturasSemAlarmeConsecutivas >= LEITURAS_PARA_CONFIRMAR_ALARME) {
    ultimoEstadoAlarme = false;
  }

  return ultimoEstadoAlarme;
}

function actualizarTudo(ph, ec, temp, ts, alarmeESP32 = null, alarmeSilenciadoESP32 = null) {
  const analiseAlarme = analisarAlarmes(ph, ec, temp);
  const clPH = analiseAlarme.estados.ph;
  const clEC = analiseAlarme.estados.ec;
  const clTemp = analiseAlarme.estados.temp;
  const bombaLigada = typeof estadoBombaESP32 === 'boolean' ? estadoBombaESP32 : verificarHorarioBomba();

  const alarmeAnteriorConfirmado = ultimoEstadoAlarme;
  const critico = confirmarAlarmeCritico(analiseAlarme.candidatoCritico);
  const bannerEl = document.getElementById('banner-alerta');
  sincronizarEstadoBotaoAlarme(
    critico,
    alarmeSilenciadoESP32
  );
  if (bannerEl) {
    if (critico && !alarmeAnteriorConfirmado) {
      bannerEl.classList.remove('silenciado');
    }
    bannerEl.style.display = critico ? 'flex' : 'none';
    bannerEl.textContent = 'ALERTA CRÍTICO ACTIVO — Verificar sistema imediatamente!';
  }

  const hora = ts ? new Date(ts).toLocaleTimeString('pt') : new Date().toLocaleTimeString('pt');
  const stUlt = document.getElementById('st-ultima');
  const stReg = document.getElementById('st-registos');
  if (stUlt) stUlt.textContent = hora;
  if (stReg) stReg.textContent = totalRegistos;

  actualizarHomeMonitorizacao(ph, ec, temp, critico, bombaLigada, analiseAlarme);

  const entrada = {
    ts: ts || Date.now(), tipo: 'leitura', ph, ec, temp, ph_est: clPH, ec_est: clEC,
    alarme: critico,
    estado: critico ? 'critico' : analiseAlarme.nivel,
    descricao: critico ? 'Alarme crítico confirmado' :
      analiseAlarme.sensoresInvalidos.length ? `Sensor inválido: ${analiseAlarme.sensoresInvalidos.join(', ')}` :
      analiseAlarme.nivel === 'atencao' ? 'Parâmetro fora do intervalo recomendado' : 'Leitura normal'
  };
  historico.push(entrada);
  historicoSistema.push(entrada);
  historicoSistema.sort((a, b) => a.ts - b.ts);
  filtrarHistorico(false);

  if (critico !== alarmeAnteriorConfirmado) {
    registrarEvento('alarme', {
      ts: entrada.ts, ph, ec, temp, alarme: true,
      estado: critico ? 'critico' : 'normal',
      descricao: critico ? 'Alarme activo: parâmetros fora dos limites seguros.' : 'Alarme resolvido.'
    });
  }

  const bombaEstado = bombaLigada ? 'ligada' : 'desligada';
  if (ultimoEstadoBomba !== bombaEstado) {
    registrarEvento('actuador', {
      ts: entrada.ts,
      descricao: `Bomba de circulação ${bombaEstado}.`,
      actuador: 'Bomba de circulação NFT',
      estado: bombaEstado, alarme: false
    });
    ultimoEstadoBomba = bombaEstado;
  }

  totalRegistos = historicoSistema.length;
  const stRegAtualizado = document.getElementById('st-registos');
  if (stRegAtualizado) stRegAtualizado.textContent = totalRegistos;

  actualizarGraficos(ph, ec, temp, entrada.ts);
}

function actualizarLeituraRealESP32(datos, ts = Date.now()) {
  const valores = [datos?.ph, datos?.ec, datos?.temperatura];
  if (valores.some(valor => valor === null || valor === undefined || valor === '' || !Number.isFinite(Number(valor)))) {
    console.warn('[ESP32] Leitura ignorada: pH, EC ou temperatura inválido.');
    return false;
  }

  const timestamp = datos.timestamp != null ? normalizarTimestampFirebase(datos.timestamp) : ts;
  actualizarTudo(
    Number(datos.ph),
    Number(datos.ec),
    Number(datos.temperatura),
    timestamp,
    typeof datos.alarme === 'boolean' ? datos.alarme : null,
    typeof datos.alarme_silenciado === 'boolean' ? datos.alarme_silenciado : null
  );
  return true;
}

function actualizarHomeMonitorizacao(ph, ec, temp, critico, bombaLigada, analiseAlarme = null) {
  const estacao = document.getElementById('estacao-atual');
  const modo = document.getElementById('modo-estacao');
  const janela = document.getElementById('janela-estacao');
  const statusEstacao = document.getElementById('status-estacao');
  const statusActuadores = document.getElementById('status-actuadores');
  const statusAlarmes = document.getElementById('status-alarmes');
  const listaCiclos = document.getElementById('lista-ciclos');
  const listaAlarmes = document.getElementById('lista-alarmes');
  const pumpCirculacao = document.getElementById('pump-circulacao');
  const pumpPH = document.getElementById('pump-ph');
  const pumpEC = document.getElementById('pump-ec');

  if (estacao) estacao.textContent = `${operacaoAnual.estacao || 'Estação 01'} — NFT`;
  if (modo) modo.textContent = operacaoAnual.modo || 'Automático';
  if (janela) janela.textContent = operacaoAnual.janela || '06:00 – 21:00';
  if (statusEstacao) statusEstacao.textContent = bombaLigada ? 'Ciclo activo' : 'Em espera';
  if (statusActuadores) statusActuadores.textContent = bombaLigada ? 'OK' : 'Aguardando';

  const homeBomba = document.getElementById('home-bomba-estado');
  const homePH = document.getElementById('home-ph-estado');
  const homeEC = document.getElementById('home-ec-estado');
  const homeTemp = document.getElementById('home-temp-estado');

  if (homeBomba) homeBomba.textContent = bombaLigada ? 'Ligada' : 'Desligada';
  const phEstado = analiseAlarme?.sensoresInvalidos.includes('pH') ? 'Sensor inválido' :
    ph < SP.ph_min || ph > SP.ph_max ? 'Instável' : 'Estável';
  const ecEstado = analiseAlarme?.sensoresInvalidos.includes('EC') ? 'Sensor inválido' :
    ec < SP.ec_min || ec > SP.ec_max ? 'Instável' : 'Estável';
  const tempEstado = analiseAlarme?.sensoresInvalidos.includes('temperatura') ? 'Sensor inválido' :
    temp < 18 || temp > SP.t_max ? 'Instável' : 'Estável';

  if (homePH) homePH.textContent = `${phEstado} · ${ph.toFixed(2)} pH`;
  if (homeEC) homeEC.textContent = `${ecEstado} · ${ec.toFixed(2)} mS/cm`;
  if (homeTemp) homeTemp.textContent = `${tempEstado} · ${temp.toFixed(1)} °C`;

  const ciclos = Array.isArray(operacaoAnual.intervalos) && operacaoAnual.intervalos.length ? operacaoAnual.intervalos : ['06:00', '12:00', '18:00'];
  if (listaCiclos) {
    listaCiclos.innerHTML = ciclos.map((item, index) => {
      const ativo = index === 0 && bombaLigada;
      return `<div class="cycle-item ${ativo ? 'active' : ''}"><span>Rega ${index + 1}</span><strong>${item}</strong></div>`;
    }).join('');
  }

  if (pumpCirculacao) {
    pumpCirculacao.textContent = bombaLigada ? 'Ligada' : 'Em espera';
    pumpCirculacao.className = bombaLigada ? '' : 'warning';
  }
  if (pumpPH) {
    pumpPH.textContent = ph < SP.ph_min || ph > SP.ph_max ? 'A dosar' : 'Normal';
    pumpPH.className = ph < SP.ph_min || ph > SP.ph_max ? 'warning' : '';
  }
  if (pumpEC) {
    pumpEC.textContent = ec < SP.ec_min ? 'A dosar' : 'Normal';
    pumpEC.className = ec < SP.ec_min ? 'warning' : '';
  }

  const alarmas = [];
  if (analiseAlarme?.sensoresInvalidos.length) {
    alarmas.push({
      tipo: 'warn',
      icon: 'sensors_off',
      txt: `Leitura inválida de ${analiseAlarme.sensoresInvalidos.join(', ')} — verificar sensor.`
    });
  }
  if (analiseAlarme?.estados.ph === 'atencao') alarmas.push({ tipo: 'warn', icon: 'warning', txt: `pH fora do intervalo recomendado (${ph.toFixed(2)})` });
  if (analiseAlarme?.estados.ph === 'critico') alarmas.push({ tipo: 'alert', icon: 'notification_important', txt: `pH crítico — leitura ${ph.toFixed(2)} (${critico ? 'alarme activo' : 'a confirmar'})` });
  if (analiseAlarme?.estados.ec === 'atencao') alarmas.push({ tipo: 'warn', icon: 'warning', txt: `EC fora do intervalo recomendado (${ec.toFixed(2)} mS/cm)` });
  if (analiseAlarme?.estados.ec === 'critico') alarmas.push({ tipo: 'alert', icon: 'notification_important', txt: `EC crítica — leitura ${ec.toFixed(2)} mS/cm (${critico ? 'alarme activo' : 'a confirmar'})` });
  if (analiseAlarme?.estados.temp === 'atencao') alarmas.push({ tipo: 'warn', icon: 'warning', txt: `Temperatura elevada (${temp.toFixed(1)}°C)` });
  if (analiseAlarme?.estados.temp === 'critico') alarmas.push({ tipo: 'alert', icon: 'notification_important', txt: `Temperatura crítica (${temp.toFixed(1)}°C)` });
  if (!alarmas.length && !critico) alarmas.push({ tipo: 'ok', icon: 'check_circle', txt: 'Sistema em condições normais.' });

  if (listaAlarmes) {
    const prioridadeAlarme = { alert: 0, warn: 1, ok: 2 };
    const alarmasOrdenadas = [...alarmas].sort((a, b) => prioridadeAlarme[a.tipo] - prioridadeAlarme[b.tipo]);
    listaAlarmes.innerHTML = alarmasOrdenadas.map(item => {
      const classe = item.tipo === 'ok' ? 'ok-item' : item.tipo === 'warn' ? 'warn-item' : 'alert-item';
      return `<li class="${classe}"><span class="material-icon alarm-list-icon" aria-hidden="true">${item.icon}</span>${item.txt}</li>`;
    }).join('');
  }

  if (statusAlarmes) {
    const confirmado = critico;
    statusAlarmes.textContent = confirmado ? 'Alerta confirmado' :
      analiseAlarme?.sensoresInvalidos.length ? 'Sensor inválido' :
      alarmas.some(a => a.tipo === 'alert') ? 'A confirmar' :
      alarmas.some(a => a.tipo === 'warn') ? 'Atenção' : 'Sem alarmes';
    statusAlarmes.classList.toggle('danger', confirmado);
  }
}

// ══════════════════════════════════════════════════════════════════
// HISTÓRICO / TABELA
// ══════════════════════════════════════════════════════════════════
function formatarEventoTipo(tipo) {
  return { leitura: 'Leitura', alarme: 'Alarme', actuador: 'Actuador', setpoint: 'Setpoint' }[tipo] || 'Evento';
}

function formatarEstadoBadge(estado) {
  if (!estado) return '<span class="pill ok">OK</span>';
  const mapa = { normal: 'ok', atencao: 'warn', critico: 'alert', ligada: 'ok', desligada: 'warn', activo: 'ok', inactivo: 'warn' };
  const key = mapa[estado.toLowerCase()] || 'ok';
  return `<span class="pill ${key}">${estado.toUpperCase()}</span>`;
}

function registrarEvento(tipo, dados = {}) {
  const evento = {
    ts: dados.ts || Date.now(), tipo,
    ph: dados.ph ?? null, ec: dados.ec ?? null, temp: dados.temp ?? null,
    alarme: Boolean(dados.alarme),
    estado: dados.estado || 'normal',
    actuador: dados.actuador || '',
    descricao: dados.descricao || '',
    detalhe: dados.detalhe || ''
  };
  historicoSistema.push(evento);
  historicoSistema.sort((a, b) => a.ts - b.ts);
  filtrarHistorico(false);
}

function renderTabela(dados) {
  const tbody = document.getElementById('corpo-tabela');
  const totalEl = document.getElementById('total-registos');
  const maisEl = document.getElementById('mostrar-mais-historico');
  if (totalEl) totalEl.textContent = `${Math.min(historicoVisiveis, dados.length)} de ${dados.length} registo(s)`;
  if (maisEl) maisEl.hidden = dados.length <= historicoVisiveis;
  if (!tbody) return;
  if (!dados.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty">Sem dados para o filtro seleccionado.</td></tr>';
    return;
  }
  const ultimos = dados.slice(Math.max(0, dados.length - historicoVisiveis)).reverse();
  tbody.innerHTML = ultimos.map(r => {
    const dt = new Date(r.ts).toLocaleString('pt', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const tipo = formatarEventoTipo(r.tipo);
    const ph = r.ph != null ? r.ph.toFixed(2) : '--';
    const ec = r.ec != null ? r.ec.toFixed(2) : '--';
    const temp = r.temp != null ? r.temp.toFixed(1) : '--';
    const estado = r.estado ? formatarEstadoBadge(r.estado) : '<span class="pill ok">OK</span>';
    const alarme = `<span class="pill ${r.alarme ? 'alert' : 'ok'}">${r.alarme ? 'SIM' : 'NÃO'}</span>`;
    const detalhes = escaparHtml(r.descricao || r.detalhe || (r.actuador ? `${r.actuador} ${r.estado || ''}` : ''));
    return `<tr>
      <td>${dt}</td><td><strong>${tipo}</strong></td><td>${ph}</td><td>${ec}</td>
      <td>${temp}</td><td>${estado}</td><td>${alarme}</td><td>${detalhes || '—'}</td>
    </tr>`;
  }).join('');
}

function escaparHtml(valor) {
  return String(valor).replace(/[&<>"']/g, caractere => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[caractere]);
}

function mostrarMaisHistorico() {
  historicoVisiveis += 200;
  renderTabela(historicoFiltrado);
}

function setHistoricoCategoria(tipo) {
  const select = document.getElementById('filtro-param');
  if (select) select.value = tipo;
  document.querySelectorAll('.history-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.historico === tipo);
  });
  filtrarHistorico();
}

function filtrarHistorico(reiniciarPaginacao = true) {
  const ini = document.getElementById('data-ini')?.value;
  const fim = document.getElementById('data-fim')?.value;
  const param = document.getElementById('filtro-param')?.value || 'leitura';
  const limiteHistorico = Date.now() - HISTORICO_JANELA_MS;
  let dados = historicoSistema.filter(r => r.ts >= limiteHistorico);
  const dataInicio = ini ? new Date(`${ini}T00:00:00`) : null;
  const dataFim = fim ? new Date(`${fim}T23:59:59.999`) : null;
  if (dataInicio) dados = dados.filter(r => r.ts >= dataInicio.getTime());
  if (dataFim) dados = dados.filter(r => r.ts <= dataFim.getTime());
  if (param !== 'todos') dados = dados.filter(r => r.tipo === param);
  if (reiniciarPaginacao) historicoVisiveis = 200;
  historicoFiltrado = dados;
  renderTabela(dados);
}

function normalizarTimestampFirebase(timestamp) {
  const valor = Number(timestamp);
  if (!Number.isFinite(valor) || valor <= 0) return Date.now();
  return valor < 1e12 ? valor * 1000 : valor;
}

function agendarRenderHistoricoFirebase() {
  if (firebaseHistoricoRenderTimeout) clearTimeout(firebaseHistoricoRenderTimeout);
  firebaseHistoricoRenderTimeout = setTimeout(() => {
    firebaseHistoricoRenderTimeout = null;
    historicoSistema.sort((a, b) => a.ts - b.ts);
    filtrarHistorico(false);
  }, 150);
}

function adicionarHistoricoFirebase(caminho, snap, criarEvento) {
  const id = `${caminho}:${snap.key}`;
  if (firebaseHistoricoIds.has(id)) return;
  const dados = snap.val();
  if (!dados || typeof dados !== 'object') return;
  firebaseHistoricoIds.add(id);
  const evento = criarEvento(dados);
  evento.ts = normalizarTimestampFirebase(dados.timestamp);
  historicoSistema.push(evento);
  if (caminho === 'leituras' &&
      Number.isFinite(evento.ph) &&
      Number.isFinite(evento.ec) &&
      Number.isFinite(evento.temp)) {
    adicionarPontoGrafico(evento.ph, evento.ec, evento.temp, evento.ts);
  }
  agendarRenderHistoricoFirebase();
}

function carregarHistoricoFirebase() {
  const mostrarErro = (caminho, erro) => {
    console.error(`[Firebase] Não foi possível carregar ${caminho}:`, erro);
    const totalEl = document.getElementById('total-registos');
    if (totalEl && historicoSistema.length === 0) totalEl.textContent = 'Erro ao carregar histórico do Firebase.';
  };

  const desde = Date.now() - HISTORICO_JANELA_MS;
  const carregarRegistosRecentes = (caminho, criarEvento) => {
    dbRef.ref(`${FB_PATH}/${caminho}`)
      .orderByChild('timestamp')
      .startAt(desde)
      .on('child_added', snap => adicionarHistoricoFirebase(caminho, snap, criarEvento), erro => mostrarErro(caminho, erro));
  };

  carregarRegistosRecentes('leituras', leitura => ({
    tipo: 'leitura',
    ph: leitura.ph != null ? Number(leitura.ph) : null,
    ec: leitura.ec != null ? Number(leitura.ec) : null,
    temp: leitura.temperatura != null ? Number(leitura.temperatura) : null,
    alarme: Boolean(leitura.alarme),
    estado: leitura.alarme ? 'critico' : 'normal',
    descricao: 'Leitura recebida do ESP32'
  }));

  carregarRegistosRecentes('alertas', alerta => ({
    tipo: 'alarme',
    ph: alerta.ph != null ? Number(alerta.ph) : null,
    ec: alerta.ec != null ? Number(alerta.ec) : null,
    temp: alerta.temperatura != null ? Number(alerta.temperatura) : null,
    alarme: true,
    estado: alerta.resolvido ? 'normal' : 'critico',
    descricao: alerta.resolvido ? 'Alerta do ESP32 (resolvido)' : 'Alerta do ESP32'
  }));

  carregarRegistosRecentes('eventos/comandos', evento => ({
    tipo: 'actuador',
    estado: '',
    descricao: evento.mensagem || `${evento.comando || 'Comando'}${evento.valor != null ? `: ${evento.valor}` : ''}`
  }));
}

function limparHistorico() {
  if (!confirm('Limpar todo o histórico local?')) return;
  historico = []; historicoSistema = []; historicoFiltrado = []; totalRegistos = 0;
  renderTabela([]);
}

function getLeiturasHistorico() {
  return historicoSistema.filter(r => r.tipo === 'leitura');
}

// ══════════════════════════════════════════════════════════════════
// EXPORTAÇÃO PDF
// ══════════════════════════════════════════════════════════════════
function exportarPDF() {
  if (!historicoFiltrado.length) { alert('Sem dados para exportar.'); return; }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF('landscape');
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 8;
  const startY = 18;
  const rowHeight = 7;
  const cols = [
    { title: 'Data/Hora', width: 34 }, { title: 'Tipo', width: 18 },
    { title: 'pH', width: 14 }, { title: 'EC', width: 16 }, { title: 'Temp', width: 16 },
    { title: 'Estado', width: 18 }, { title: 'Alarme', width: 16 }, { title: 'Detalhes', width: 60 }
  ];
  const colPositions = [];
  let currentX = marginX;
  cols.forEach(col => { colPositions.push({ x: currentX, width: col.width }); currentX += col.width; });

  const getCellX = (index) => {
    const before = colPositions.slice(0, index).reduce((sum, item) => sum + item.width, 0);
    return marginX + before;
  };

  doc.setFillColor(15, 118, 110);
  doc.rect(0, 0, pageWidth, 18, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont(undefined, 'bold');
  doc.text('Relatório — Sistema Hidropónico NFT', 12, 12);

  const linhas = historicoFiltrado.slice(-500).map(r => ({
    data: new Date(r.ts).toLocaleString('pt'),
    tipo: formatarEventoTipo(r.tipo),
    ph: r.ph != null ? r.ph.toFixed(2) : '--',
    ec: r.ec != null ? r.ec.toFixed(2) : '--',
    temp: r.temp != null ? r.temp.toFixed(1) : '--',
    estado: (r.estado || 'normal').toUpperCase(),
    alarme: r.alarme ? 'SIM' : 'NÃO',
    detalhes: (r.descricao || r.detalhe || r.actuador || '—').slice(0, 100)
  }));

  let y = startY;
  doc.setFontSize(7);
  doc.setFont(undefined, 'bold');
  cols.forEach((col, index) => {
    const x = getCellX(index);
    doc.setDrawColor(148, 163, 184);
    doc.setFillColor(30, 64, 175);
    doc.setTextColor(255, 255, 255);
    doc.rect(x, y, col.width, rowHeight, 'FD');
    doc.text(col.title, x + 2, y + 5);
  });
  y += rowHeight;
  doc.setFont(undefined, 'normal');
  doc.setFontSize(6.5);

  linhas.forEach((linha, index) => {
    if (y > pageHeight - 18) {
      doc.addPage();
      y = 16;
    }
    const rowValues = [linha.data, linha.tipo, linha.ph, linha.ec, linha.temp, linha.estado, linha.alarme, linha.detalhes];
    const rowColor = index % 2 === 0 ? [245, 248, 250] : [255, 255, 255];
    cols.forEach((col, colIndex) => {
      const x = getCellX(colIndex);
      doc.setDrawColor(148, 163, 184);
      doc.setFillColor(...rowColor);
      doc.setTextColor(0, 0, 0);
      doc.rect(x, y, col.width, rowHeight, 'FD');
      doc.text(String(rowValues[colIndex]), x + 2, y + 5, { maxWidth: col.width - 4 });
    });
    y += rowHeight;
  });
  doc.save('relatorio_nft_' + new Date().toISOString().slice(0, 10) + '.pdf');
}

function aplicarBordasExcel(ws, linhas, colunas) {
  const borderStyle = {
    top: { style: 'thin', color: { rgb: 'FFB7BDC7' } },
    bottom: { style: 'thin', color: { rgb: 'FFB7BDC7' } },
    left: { style: 'thin', color: { rgb: 'FFB7BDC7' } },
    right: { style: 'thin', color: { rgb: 'FFB7BDC7' } }
  };

  const totalLinhas = linhas.length + 1;
  for (let row = 1; row <= totalLinhas; row += 1) {
    for (let col = 1; col <= colunas; col += 1) {
      const cellRef = XLSX.utils.encode_cell({ r: row - 1, c: col - 1 });
      const cell = ws[cellRef] || { t: 's', v: '' };
      cell.s = { ...cell.s, border: borderStyle };
      ws[cellRef] = cell;
    }
  }

  if (ws['!ref']) {
    const range = XLSX.utils.decode_range(ws['!ref']);
    range.s.c = 0;
    range.s.r = 0;
    ws['!autofilter'] = { ref: XLSX.utils.encode_range(range) };
  }
}

// ══════════════════════════════════════════════════════════════════
// EXPORTAÇÃO EXCEL
// ══════════════════════════════════════════════════════════════════
function exportarExcel() {
  const leituras = getLeiturasHistorico();
  if (!leituras.length) { alert('Sem leituras registadas para exportar.'); return; }
  const cabecalho = [['Data/Hora', 'Tipo', 'pH', 'EC (mS/cm)', 'Temperatura (°C)', 'Estado', 'Alarme', 'Detalhes']];
  const linhas = leituras.map(r => [
    new Date(r.ts).toLocaleString('pt'),
    formatarEventoTipo(r.tipo),
    r.ph != null ? Number(r.ph).toFixed(2) : '--',
    r.ec != null ? Number(r.ec).toFixed(2) : '--',
    r.temp != null ? Number(r.temp).toFixed(1) : '--',
    (r.estado || 'normal').toUpperCase(),
    r.alarme ? 'SIM' : 'NÃO',
    (r.descricao || r.detalhe || r.actuador || '—')
  ]);
  const ws = XLSX.utils.aoa_to_sheet(cabecalho.concat(linhas));
  ws['!cols'] = [{ wch: 22 }, { wch: 14 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 16 }, { wch: 12 }, { wch: 38 }];

  const headerRange = XLSX.utils.decode_range(ws['!ref']);
  for (let c = headerRange.s.c; c <= headerRange.e.c; c += 1) {
    const ref = XLSX.utils.encode_cell({ r: headerRange.s.r, c });
    const cell = ws[ref] || { t: 's', v: '' };
    cell.s = {
      fill: { patternType: 'solid', fgColor: { rgb: 'FFDBEAFE' } },
      font: { bold: true, color: { rgb: 'FF0F172A' } },
      alignment: { vertical: 'center', horizontal: 'center' },
      border: {
        top: { style: 'thin', color: { rgb: 'FF94A3B8' } },
        bottom: { style: 'thin', color: { rgb: 'FF94A3B8' } },
        left: { style: 'thin', color: { rgb: 'FF94A3B8' } },
        right: { style: 'thin', color: { rgb: 'FF94A3B8' } }
      }
    };
    ws[ref] = cell;
  }

  const dataRange = XLSX.utils.decode_range(ws['!ref']);
  for (let r = 1; r <= dataRange.e.r; r += 1) {
    for (let c = 0; c <= dataRange.e.c; c += 1) {
      const ref = XLSX.utils.encode_cell({ r, c });
      const cell = ws[ref] || { t: 's', v: '' };
      const rowColor = r % 2 === 0 ? 'FFFFFFFF' : 'FFF5F8FA';
      cell.s = {
        fill: { patternType: 'solid', fgColor: { rgb: rowColor } },
        font: { color: { rgb: 'FF000000' } },
        border: {
          top: { style: 'thin', color: { rgb: 'FFB7BDC7' } },
          bottom: { style: 'thin', color: { rgb: 'FFB7BDC7' } },
          left: { style: 'thin', color: { rgb: 'FFB7BDC7' } },
          right: { style: 'thin', color: { rgb: 'FFB7BDC7' } }
        },
        alignment: { vertical: 'center', wrapText: true }
      };
      ws[ref] = cell;
    }
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Histórico NFT');
  XLSX.writeFile(wb, 'historico_nft_' + new Date().toISOString().slice(0, 10) + '.xlsx');
}

// ══════════════════════════════════════════════════════════════════
// SETPOINTS
// ══════════════════════════════════════════════════════════════════
function atualizarCamposSetpoints() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('sp-ph-min', SP.ph_min); set('sp-ph-max', SP.ph_max);
  set('sp-ph-crit-l', SP.ph_crit_l); set('sp-ph-crit-h', SP.ph_crit_h);
  set('sp-ec-min', SP.ec_min); set('sp-ec-max', SP.ec_max);
  set('sp-ec-crit-l', SP.ec_crit_l); set('sp-ec-crit-h', SP.ec_crit_h);
  set('sp-t-max', SP.t_max); set('sp-t-crit', SP.t_crit);
  set('sp-t-ph', SP.t_dose_ph); set('sp-t-ec', SP.t_dose_ec);
  const spPh = document.getElementById('sp-ph');
  const spEc = document.getElementById('sp-ec');
  if (spPh) spPh.textContent = `Setpoint: ${SP.ph_min} – ${SP.ph_max}`;
  if (spEc) spEc.textContent = `Setpoint: ${SP.ec_min} – ${SP.ec_max}`;
}

function carregarConfigEstacao(nome) {
  const chave = nome || 'Primavera';
  estacaoActiva = chave;
  const cfg = estacoesConfig[chave] || estacoesConfig['Primavera'];
  Object.assign(SP, cfg.setpoints);
  atualizarCamposSetpoints();

  const periodos = cfg.periodos || ['06:00', '12:00', '18:00'];
  const numIrrig = document.getElementById('num-irrigacoes');
  if (numIrrig) numIrrig.value = periodos.length || 3;
  renderPeriodosIrrigacao();
  Array.from({ length: periodos.length }, (_, i) => {
    const input = document.getElementById(`periodo-${i + 1}`);
    if (input) input.value = periodos[i] || '06:00';
  });
  const durIrrig = document.getElementById('duracao-irrigacao');
  if (durIrrig) durIrrig.value = cfg.duracaoIrrigacao || 15;
  const selEst = document.getElementById('sel-estacao-config');
  if (selEst) selEst.value = chave;
  const opEstacao = document.getElementById('op-estacao');
  if (opEstacao) opEstacao.value = chave;

  if (typeof operacaoAnual !== 'undefined') {
    operacaoAnual.estacao = chave;
    operacaoAnual.intervalos = [...periodos];
    operacaoAnual.intervaloDuracao = Number(cfg.duracaoIrrigacao || 15);
    renderOperacaoSlots();
    syncOperacaoUI();
  }
}

function guardarConfigEstacao() {
  if (!estacaoActiva) return;
  const cfg = estacoesConfig[estacaoActiva] || { setpoints: {}, periodos: [], duracaoIrrigacao: 15 };
  cfg.setpoints = {
    ph_min: parseFloat(document.getElementById('sp-ph-min').value),
    ph_max: parseFloat(document.getElementById('sp-ph-max').value),
    ph_crit_l: parseFloat(document.getElementById('sp-ph-crit-l').value),
    ph_crit_h: parseFloat(document.getElementById('sp-ph-crit-h').value),
    ec_min: parseFloat(document.getElementById('sp-ec-min').value),
    ec_max: parseFloat(document.getElementById('sp-ec-max').value),
    ec_crit_l: parseFloat(document.getElementById('sp-ec-crit-l').value),
    ec_crit_h: parseFloat(document.getElementById('sp-ec-crit-h').value),
    t_max: parseFloat(document.getElementById('sp-t-max').value),
    t_crit: parseFloat(document.getElementById('sp-t-crit').value),
    t_dose_ph: parseFloat(document.getElementById('sp-t-ph').value),
    t_dose_ec: parseFloat(document.getElementById('sp-t-ec').value)
  };
  const total = Math.max(1, Math.min(12, Number(document.getElementById('num-irrigacoes').value || 3)));
  cfg.periodos = Array.from({ length: total }, (_, i) => document.getElementById(`periodo-${i + 1}`)?.value || '06:00');
  cfg.duracaoIrrigacao = parseInt(document.getElementById('duracao-irrigacao').value || 15, 10);
  Object.assign(SP, cfg.setpoints);
  atualizarCamposSetpoints();
  if (operacaoAnual.estacao === estacaoActiva) {
    operacaoAnual.intervalos = [...cfg.periodos];
    operacaoAnual.intervaloDuracao = cfg.duracaoIrrigacao;
    syncOperacaoUI();
    guardarPlanoOperacao();
    publicarConfiguracaoOperacaoMQTT();
  }
  if (dbRef && firebaseConnected) {
    dbRef.ref(FB_PATH + '/configuracao/estacoes/' + estacaoActiva).set({...cfg, actualizadoEm: firebase.database.ServerValue.TIMESTAMP}).catch(e => console.error('[Firebase] Configuração da estação não guardada:', e));
    dbRef.ref(FB_PATH + '/setpoints').set(cfg.setpoints).catch(e => console.error('[Firebase] Setpoints activos não guardados:', e));
  }
  try { localStorage.setItem('nft-estacoes-config', JSON.stringify(estacoesConfig)); } catch (_) {}
  alert(`✅ Configuração guardada para ${estacaoActiva}${firebaseConnected ? ' no Firebase' : ' localmente'}.`);
}

function guardarSetpoints(tipo) {
  if (tipo === 'gsm') {
    const inputNumero = document.getElementById('sp-gsm-num');
    const numero = (inputNumero?.value || '').replace(/[\s()-]/g, '');
    if (!/^\+\d{8,15}$/.test(numero)) {
      alert('Introduza um número GSM válido com indicativo internacional, por exemplo: +258871234567.');
      return;
    }

    let erroArmazenamentoLocal = null;
    try {
      localStorage.setItem('gsmNumeroOperador', numero);
    } catch (err) {
      console.error('Não foi possível guardar o número GSM neste navegador:', err);
      erroArmazenamentoLocal = err;
    }

    if (inputNumero) inputNumero.value = numero;
    if (!dbRef) {
      if (erroArmazenamentoLocal) {
        alert('Não foi possível guardar o número GSM: ' + erroArmazenamentoLocal.message);
        return;
      }
      alert('✅ Número GSM guardado neste navegador.\nLigue ao Firebase para o guardar também no sistema.');
      return;
    }

    dbRef.ref(FB_PATH + '/gsm/numero').set(numero)
      .then(() => alert(erroArmazenamentoLocal
        ? '✅ Número GSM guardado no Firebase, mas não neste navegador: ' + erroArmazenamentoLocal.message
        : '✅ Número GSM guardado no Firebase.'))
      .catch(err => {
        console.error('Não foi possível guardar o número GSM no Firebase:', err);
        alert('❌ Não foi possível guardar o número GSM no Firebase: ' + err.message +
              (erroArmazenamentoLocal ? '' : '\nO número continua guardado neste navegador.'));
      });
    return;
  }

  const campos = {
    ph: [
      ['ph_min', 'sp-ph-min'], ['ph_max', 'sp-ph-max'],
      ['ph_crit_l', 'sp-ph-crit-l'], ['ph_crit_h', 'sp-ph-crit-h']
    ],
    ec: [
      ['ec_min', 'sp-ec-min'], ['ec_max', 'sp-ec-max'],
      ['ec_crit_l', 'sp-ec-crit-l'], ['ec_crit_h', 'sp-ec-crit-h']
    ],
    temp: [
      ['t_max', 'sp-t-max'], ['t_crit', 'sp-t-crit'],
      ['t_dose_ph', 'sp-t-ph'], ['t_dose_ec', 'sp-t-ec']
    ]
  }[tipo];
  if (!campos) {
    console.error('[Configuração] Grupo de setpoints desconhecido:', tipo);
    return;
  }

  const valores = {};
  for (const [chave, id] of campos) {
    const input = document.getElementById(id);
    if (!input || !input.reportValidity()) return;
    const valor = input.valueAsNumber;
    if (!Number.isFinite(valor)) {
      input.focus();
      alert('Introduza valores numéricos válidos para guardar a configuração.');
      return;
    }
    valores[chave] = valor;
  }

  const limitesValidos = tipo === 'ph'
    ? valores.ph_crit_l < valores.ph_min &&
      valores.ph_min <= valores.ph_max &&
      valores.ph_max < valores.ph_crit_h
    : tipo === 'ec'
      ? valores.ec_crit_l < valores.ec_min &&
        valores.ec_min <= valores.ec_max &&
        valores.ec_max < valores.ec_crit_h
      : valores.t_max < valores.t_crit;
  if (!limitesValidos) {
    alert(tipo === 'temp'
      ? 'A temperatura crítica deve ser superior à temperatura máxima.'
      : 'Os limites críticos devem envolver os valores mínimo e máximo de controlo.');
    return;
  }

  Object.assign(SP, valores);
  atualizarCamposSetpoints();
  const setpointsFB = {...SP};
  const perfil = estacoesConfig[estacaoActiva];
  if (perfil) perfil.setpoints = {...setpointsFB};
  if (operacaoAnual.estacao === estacaoActiva) {
    publicarConfiguracaoOperacaoMQTT();
  }

  let erroArmazenamentoLocal = null;
  try {
    localStorage.setItem('nft-estacoes-config', JSON.stringify(estacoesConfig));
  } catch (err) {
    console.error('[Configuração] Não foi possível guardar os setpoints neste navegador:', err);
    erroArmazenamentoLocal = err;
  }

  if (!dbRef) {
    alert(erroArmazenamentoLocal
      ? 'Não foi possível guardar a configuração: ' + erroArmazenamentoLocal.message
      : `✅ Configuração de ${tipo.toUpperCase()} guardada neste navegador. Ligue o Firebase para sincronizar com o sistema.`);
    return;
  }

  const atualizacao = {
    setpoints: setpointsFB,
    [`configuracao/estacoes/${estacaoActiva}`]: {
      ...perfil,
      actualizadoEm: firebase.database.ServerValue.TIMESTAMP
    }
  };
  dbRef.ref(FB_PATH).update(atualizacao)
    .then(() => alert(erroArmazenamentoLocal
      ? `✅ Configuração guardada no Firebase, mas não neste navegador: ${erroArmazenamentoLocal.message}`
      : `✅ Configuração de ${tipo.toUpperCase()} guardada no Firebase. O ESP32 aplicará os novos valores.`))
    .catch(err => {
      console.error('[Firebase] Não foi possível guardar os setpoints:', err);
      alert('❌ Não foi possível guardar a configuração no Firebase: ' + err.message +
        (erroArmazenamentoLocal ? '' : '\nOs valores continuam guardados neste navegador.'));
    });
}

function testarSMS() {
  const statusEl = document.getElementById('gsm-test-status');
  const button = document.getElementById('btn-test-sms');
  const inputNumero = document.getElementById('sp-gsm-num');
  const numero = (inputNumero?.value || '').replace(/[\s()-]/g, '');
  if (!/^\+\d{8,15}$/.test(numero)) {
    if (statusEl) statusEl.textContent = 'Introduza e guarde um número válido com indicativo internacional.';
    return;
  }
  if (smsTestInProgress) return;
  if (!publicarComandoMQTT('gsm_teste', numero)) return;
  smsTestInProgress = true;
  if (button) button.disabled = true;
  if (statusEl) statusEl.textContent = 'Pedido enviado por MQTT; aguardar resultado do ESP32...';
  setTimeout(() => { smsTestInProgress = false; if (button) button.disabled = false; }, 90000);
  if (dbRef && firebaseConnected) {
    dbRef.ref(FB_PATH + '/gsm/test/request').set({id: String(Date.now()), numero, origem: 'dashboard-mqtt', timestamp: firebase.database.ServerValue.TIMESTAMP})
      .catch(err => console.error('[Firebase] Não guardou o pedido de teste GSM:', err));
  }
}
function actualizarCicloLeituraUI() {
  const input = document.getElementById('intervalo-leitura-segundos');
  const status = document.getElementById('st-ciclo-leitura');
  if (input) input.value = intervaloLeituraSegundos;
  if (status) status.textContent = `${intervaloLeituraSegundos} segundos`;
}

function guardarCicloLeitura() {
  const input = document.getElementById('intervalo-leitura-segundos');
  const status = document.getElementById('intervalo-leitura-status');
  const valor = Number(input?.value);
  if (!Number.isInteger(valor) || valor < 5 || valor > 3600) {
    if (status) status.textContent = 'Escolha um intervalo inteiro entre 5 e 3600 segundos.';
    return;
  }

  intervaloLeituraSegundos = valor;
  actualizarCicloLeituraUI();
  let erroArmazenamentoLocal = null;
  try {
    localStorage.setItem('intervaloLeituraSegundos', String(valor));
  } catch (err) {
    console.error('Não foi possível guardar o ciclo de leituras neste navegador:', err);
    erroArmazenamentoLocal = err;
  }

  if (!dbRef) {
    if (erroArmazenamentoLocal) {
      if (status) status.textContent = 'Não foi possível guardar: ' + erroArmazenamentoLocal.message;
      return;
    }
    if (status) status.textContent = `Ciclo de ${valor} segundos guardado neste navegador. Ligue o Firebase para aplicar no ESP32.`;
    return;
  }

  dbRef.ref(FB_PATH + '/configuracao/intervaloLeituraSegundos').set(valor)
    .then(() => {
      if (status) status.textContent = erroArmazenamentoLocal
        ? `Ciclo de ${valor} segundos guardado no Firebase; não foi guardado neste navegador: ${erroArmazenamentoLocal.message}`
        : `Ciclo de ${valor} segundos guardado. O ESP32 aplica a alteração no próximo ciclo.`;
    })
    .catch(err => {
      console.error('Não foi possível guardar o ciclo de leituras no Firebase:', err);
      if (status) status.textContent = 'Falha ao guardar no Firebase: ' + err.message +
        (erroArmazenamentoLocal ? '' : ' O valor foi mantido neste navegador.');
    });
}

function formatarDataRelatorioGSM(timestamp) {
  const valor = Number(timestamp);
  return Number.isFinite(valor) && valor > 0
    ? new Date(valor).toLocaleString('pt', { dateStyle: 'short', timeStyle: 'medium' })
    : '--';
}

function actualizarRelatorioGSMUI() {
  const badge = document.getElementById('st-gsm');
  const resumo = document.getElementById('gsm-relatorio-atual');
  const testeStatus = document.getElementById('gsm-test-status');
  if (!gsmStatusAtual) {
    if (badge) badge.textContent = 'Sem relatório do ESP32';
    if (resumo) resumo.textContent = 'Sem dados reais recebidos. Confirme que o ESP32 está ligado e usa o firmware com diagnóstico GSM.';
    if (testeStatus) testeStatus.textContent = 'Sem diagnóstico GSM recebido.';
    return;
  }

  const estado = gsmStatusAtual.estado || 'Estado desconhecido';
  const sinalRssi = Number(gsmStatusAtual.sinalRssi);
  const sinalDbm = Number(gsmStatusAtual.sinalDbm);
  const sinal = sinalRssi >= 0 && sinalRssi <= 31
    ? `CSQ ${sinalRssi}/31 (~${sinalDbm} dBm)`
    : 'Sem leitura';
  const timestamp = Number(gsmStatusAtual.timestamp);
  const desactualizado = !Number.isFinite(timestamp) || Date.now() - timestamp > 120000;
  if (badge) badge.textContent = desactualizado ? 'Relatório desactualizado' : estado;
  if (resumo) {
    const sms = gsmStatusAtual.ultimoSms || {};
    const ultimoSms = sms.estado && sms.estado !== 'Sem envio registado'
      ? ` Último SMS: ${sms.estado}${sms.numero ? ` para ${sms.numero}` : ''}${sms.detalhe ? ` — ${sms.detalhe}` : ''}.`
      : ' Ainda não há envio de SMS registado.';
    resumo.textContent = `${desactualizado ? 'Sem actualização recente. ' : ''}Módulo: ${gsmStatusAtual.moduloRespondendo ? 'a responder' : 'sem resposta'}; SIM: ${gsmStatusAtual.simPronto ? 'pronto' : 'não pronto'}; rede: ${gsmStatusAtual.rede || 'desconhecida'}; sinal: ${sinal}. ${gsmStatusAtual.detalhe || ''}${ultimoSms} Última verificação: ${formatarDataRelatorioGSM(timestamp)}.`;
  }
  if (testeStatus && !smsTestInProgress) {
    testeStatus.textContent = `${estado}: ${gsmStatusAtual.detalhe || 'sem detalhe adicional'}`;
  }
}

function renderRelatoriosGSM() {
  const tbody = document.getElementById('gsm-relatorios-corpo');
  if (!tbody) return;
  const relatorios = Array.from(gsmRelatorios.values())
    .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))
    .slice(0, 20);
  tbody.replaceChildren();
  if (!relatorios.length) {
    const row = tbody.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 5;
    cell.className = 'empty';
    cell.textContent = 'Sem relatórios recebidos do ESP32.';
    return;
  }

  relatorios.forEach(relatorio => {
    const row = tbody.insertRow();
    const sinalRssi = Number(relatorio.sinalRssi);
    const sinalDbm = Number(relatorio.sinalDbm);
    const sinal = sinalRssi >= 0 && sinalRssi <= 31 ? `CSQ ${sinalRssi}/31 (~${sinalDbm} dBm)` : 'Sem leitura';
    const destino = relatorio.numero ? ` Número: ${relatorio.numero}.` : '';
    const campos = [
      formatarDataRelatorioGSM(relatorio.timestamp),
      relatorio.tipo === 'sms' ? 'SMS' : 'Diagnóstico',
      `${relatorio.estado || 'Estado desconhecido'} / ${relatorio.rede || 'Rede desconhecida'} / SIM ${relatorio.sim || 'desconhecido'}`,
      sinal,
      `${relatorio.resultado || ''}${relatorio.detalhe ? ` — ${relatorio.detalhe}` : ''}${destino}`
    ];
    campos.forEach(valor => {
      const cell = row.insertCell();
      cell.textContent = valor;
    });
  });
}

// ══════════════════════════════════════════════════════════════════
// MQTT — CANAL DE COMANDOS EM TEMPO REAL (Firebase continua como base de dados)
// ══════════════════════════════════════════════════════════════════
function ligarMQTT() {
  if (typeof mqtt === 'undefined') {
    console.error('[MQTT] Biblioteca mqtt.js não carregada.');
    return;
  }
  if (!MQTT_WS_URL.startsWith('wss://') || MQTT_WS_URL.includes('COLOQUE_') || MQTT_USER.includes('COLOQUE_')) {
    console.warn('[MQTT] Preencha URL WSS, utilizador e senha do broker no início de app.js.');
    return;
  }
  try { if (mqttClient) mqttClient.end(true); } catch (_) {}
  mqttClient = mqtt.connect(MQTT_WS_URL, {
    username: MQTT_USER, password: MQTT_PASSWORD,
    clientId: 'nft-dashboard-' + Math.random().toString(16).slice(2, 10),
    clean: true, connectTimeout: 10000, reconnectPeriod: 3000,
    keepalive: 30
  });
  mqttClient.on('connect', () => {
    mqttConnected = true;
    console.log('[MQTT] Dashboard ligado ao broker.');
    mqttClient.subscribe(`${MQTT_BASE}/estado/#`, { qos: 1 });
    mqttClient.subscribe(`${MQTT_BASE}/resposta/#`, { qos: 1 });
    publicarConfiguracaoOperacaoMQTT();
    const st = document.getElementById('st-wifi');
    if (st) st.textContent = 'MQTT ligado';
    atualizarEstadoConexao();
  });
  mqttClient.on('reconnect', () => { mqttConnected = false; console.warn('[MQTT] A reconectar...'); });
  mqttClient.on('close', () => { mqttConnected = false; atualizarEstadoConexao(); });
  mqttClient.on('error', err => console.error('[MQTT] Erro:', err.message));
  mqttClient.on('message', (topic, bytes) => {
    const texto = bytes.toString();
    console.log(`[MQTT RX] ${topic}: ${texto}`);
    if (topic === `${MQTT_BASE}/estado/ligacao`) {
      const estadoLigacao = texto.trim().toLowerCase();
      if (estadoLigacao === 'online' || estadoLigacao === 'offline') {
        esp32Online = estadoLigacao === 'online';
        atualizarEstadoConexao();
      } else {
        console.warn('[MQTT] Estado de ligação do ESP32 desconhecido:', texto);
      }
    } else if (topic === `${MQTT_BASE}/estado/actuadores`) {
      try {
        const a = JSON.parse(texto); mqttLastState = a;
        if (typeof a.modo_automatico === 'boolean') {
          operacaoAnual.modo = a.modo_automatico ? 'Automático' : 'Manual';
          syncOperacaoUI();
        }
        if (typeof a.estacao === 'string' && estacoesConfig[a.estacao]) {
          const estacaoConfirmada = !pedidoEstacaoPendente ||
            pedidoEstacaoPendente.ate < Date.now() ||
            a.estacao === pedidoEstacaoPendente.valor;
          if (estacaoConfirmada) {
            operacaoAnual.estacao = a.estacao;
            pedidoEstacaoPendente = null;
          }
          const seletorEstacao = document.getElementById('op-estacao');
          if (seletorEstacao && estacaoConfirmada) seletorEstacao.value = a.estacao;
        }
        if (typeof a.alarme === 'boolean') {
          sincronizarEstadoBotaoAlarme(
            a.alarme,
            typeof a.alarme_silenciado === 'boolean' ? a.alarme_silenciado : null
          );
        }
        const bomba = document.getElementById('op-bomba-circulacao');
        if (bomba && typeof a.bomba_circulacao === 'boolean') {
          const estadoConfirmado = !pedidoBombaPendente ||
            pedidoBombaPendente.ate < Date.now() ||
            (a.bomba_circulacao ? 'ON' : 'OFF') === pedidoBombaPendente.valor;
          if (estadoConfirmado) {
            bomba.checked = a.bomba_circulacao;
            estadoBombaESP32 = a.bomba_circulacao;
            operacaoAnual.bombaCirculacao = a.bomba_circulacao;
            pedidoBombaPendente = null;
          }
          const home = document.getElementById('home-bomba-estado');
          if (home && estadoConfirmado) home.textContent = a.bomba_circulacao ? 'Ligada' : 'Desligada';
          syncOperacaoUI();
        }
        if (dbRef && firebaseConnected) dbRef.ref(FB_PATH + '/actuadores').set({...a, origem: 'mqtt', timestamp: firebase.database.ServerValue.TIMESTAMP}).catch(e => console.error('[Firebase] Estado MQTT não guardado:', e));
      } catch (e) { console.error('[MQTT] Estado de actuadores inválido:', e); }
    } else if (topic === `${MQTT_BASE}/estado/sensores`) {
      try {
        const d = JSON.parse(texto);
        if (!firebaseConnected && esp32Online) actualizarLeituraRealESP32(d);
        if (dbRef && firebaseConnected) {
          dbRef.ref(FB_PATH + '/actual').update({...d, origem: 'mqtt', timestamp: firebase.database.ServerValue.TIMESTAMP}).catch(e => console.error('[Firebase] Telemetria MQTT não guardada:', e));
        }
      } catch (e) { console.error('[MQTT] Telemetria inválida:', e); }
    } else if (topic === `${MQTT_BASE}/estado/operacao`) {
      try {
        const operacao = JSON.parse(texto);
        if (typeof operacao.estacao === 'string' && estacoesConfig[operacao.estacao] &&
            (!pedidoEstacaoPendente || pedidoEstacaoPendente.ate < Date.now() || operacao.estacao === pedidoEstacaoPendente.valor)) {
          operacaoAnual.estacao = operacao.estacao;
          pedidoEstacaoPendente = null;
        }
        if (typeof operacao.modo_automatico === 'boolean') {
          operacaoAnual.modo = operacao.modo_automatico ? 'Automático' : 'Manual';
        }
        syncOperacaoUI();
      } catch (e) { console.error('[MQTT] Estado de operação inválido:', e); }
    } else if (topic === `${MQTT_BASE}/estado/gsm`) {
      try {
        const d = JSON.parse(texto);
        if (d.estado || typeof d.moduloRespondendo === 'boolean') {
          gsmStatusAtual = {
            ...d,
            timestamp: Number(d.timestamp) > 0 ? Number(d.timestamp) * 1000 : Date.now()
          };
          actualizarRelatorioGSMUI();
        }
        if (d.status) {
          const statusEl = document.getElementById('gsm-test-status');
          if (statusEl) statusEl.textContent = d.status === 'sent'
            ? 'ESP32 submeteu o SMS ao módulo GSM; a entrega final depende da rede móvel.'
            : `Falha no teste GSM: ${d.message || d.status}`;
          smsTestInProgress = false;
          const smsButton = document.getElementById('btn-test-sms');
          if (smsButton) smsButton.disabled = false;
        }
        if (dbRef && firebaseConnected) {
          const destino = d.status ? '/gsm/test/status' : '/gsm/status';
          dbRef.ref(FB_PATH + destino).set({...d, timestamp: firebase.database.ServerValue.TIMESTAMP}).catch(e => console.error(e));
        }
      } catch (e) { console.error('[MQTT] Estado GSM inválido:', e); }
    } else if (topic.startsWith(`${MQTT_BASE}/resposta/`)) {
      const respostaAlarme = texto.trim().toLowerCase();
      if (respostaAlarme.startsWith('bomba_circulacao:')) {
        const ligado = respostaAlarme.endsWith(':on');
        estadoBombaESP32 = ligado;
        operacaoAnual.bombaCirculacao = ligado;
        pedidoBombaPendente = null;
      }
      if (respostaAlarme === 'alarme:silenciado' && estadoBotaoAlarmeAtivo) {
        sincronizarEstadoBotaoAlarme(true, true);
      } else if (respostaAlarme === 'alarme:reactivado' && estadoBotaoAlarmeAtivo) {
        sincronizarEstadoBotaoAlarme(true, false);
      }
      const pill = document.getElementById('op-status-pill');
      if (pill) pill.textContent = texto;
      syncOperacaoUI();
      if (dbRef && firebaseConnected) dbRef.ref(FB_PATH + '/eventos/comandos').push({mensagem: texto, topico: topic, timestamp: firebase.database.ServerValue.TIMESTAMP}).catch(e => console.error('[Firebase] Não guardou evento MQTT:', e));
    }
  });
}

function publicarComandoMQTT(nome, valor, retain = false) {
  if (!mqttClient || !mqttConnected) {
    if (dbRef && firebaseConnected) {
      const firebaseValor = nome === 'bomba_circulacao'
        ? String(valor).toUpperCase() === 'ON'
        : nome === 'dosagem_ph' || nome === 'dosagem_ec'
          ? true
          : String(valor);
      dbRef.ref(FB_PATH + '/comandos/' + nome).set(firebaseValor)
        .then(() => console.log(`[Firebase] Comando enviado: ${nome} <= ${firebaseValor}`))
        .catch(err => console.error('[Firebase] Falha ao enviar comando:', err));
      return true;
    }
    alert('MQTT e Firebase não estão ligados. Não foi possível enviar o comando.');
    console.error('[MQTT/Firebase] Comando não enviado:', nome, valor);
    return false;
  }
  const topico = `${MQTT_BASE}/comando/${nome}`;
  if (nome === 'bomba_circulacao') {
    pedidoBombaPendente = {
      valor: String(valor).toUpperCase(),
      ate: Date.now() + 8000
    };
  }
  if (nome === 'config_operacao') {
    const partes = String(valor).split(';');
    pedidoEstacaoPendente = {
      valor: partes[1] || operacaoAnual.estacao,
      ate: Date.now() + 8000
    };
  }
  mqttClient.publish(topico, String(valor), { qos: 1, retain }, err => {
    if (err) {
      console.error('[MQTT] Falha no envio:', err);
      alert('Falha ao enviar comando MQTT: ' + err.message);
      if (nome === 'silenciar_alarme') {
        pedidoSilenciarAlarme = false;
        atualizarIconeSilenciarAlarme();
      }
    }
    else {
      console.log(`[MQTT TX] ${topico} <= ${valor}`);
      const pill = document.getElementById('op-status-pill');
      if (pill) pill.textContent = `Enviado: ${nome} — a aguardar ESP32`;
    }
  });
  return true;
}

// ══════════════════════════════════════════════════════════════════
// FIREBASE — ligação + listeners
// ══════════════════════════════════════════════════════════════════
function ligarFirebase(silencioso = false) {
  if (firebaseConnecting) return;

  const apiKey = FB_API_KEY.trim();
  const dbURL = FB_DB_URL.trim();

  if (!apiKey || !dbURL || apiKey.indexOf('COLE_AQUI') >= 0) {
    const mensagem = 'Configure FB_API_KEY e FB_DB_URL no topo do app.js.';
    console.error(mensagem);
    if (!silencioso) alert(mensagem);
    return;
  }

  firebaseConnecting = true;
  if (firebaseRetryTimeout) {
    clearTimeout(firebaseRetryTimeout);
    firebaseRetryTimeout = null;
  }
  atualizarEstadoConexao();

  try {
    if (!firebase.apps.length) {
      firebase.initializeApp({ apiKey, databaseURL: dbURL });
    }
    dbRef = firebase.database();

    firebase.auth().signInAnonymously()
      .then(() => {
        console.log('✅ Autenticado anonimamente');
        firebaseConnecting = false;

        if (!firebaseListenersAttached) {
          firebaseListenersAttached = true;
          dbRef.ref('.info/connected').on('value', snap => {
            firebaseConnected = snap.val() === true;
            atualizarEstadoConexao();
            if (firebaseConnected) {
              const stWifi = document.getElementById('st-wifi');
              if (stWifi) stWifi.textContent = 'Firebase OK';
              if (!silencioso) {
                alert('✅ Ligado ao Firebase com sucesso! A receber dados do ESP32...');
                silencioso = true;
              }
              return;
            }

            const stWifi = document.getElementById('st-wifi');
            if (stWifi) stWifi.textContent = 'Firebase offline';
          });

          // Listener: sistema/actual
          dbRef.ref(FB_PATH + '/actual').on('value', snap => {
            const d = snap.val();
            if (!d) return;
            if (!actualizarLeituraRealESP32(d)) return;
            if (typeof d.alarme === 'boolean') {
              const st = document.getElementById('status-alarmes');
              if (st && d.alarme) st.textContent = 'Alarme activo';
            }
          });

          // Estados reais dos relés publicados pelo ESP32
          dbRef.ref(FB_PATH + '/actuadores').on('value', snap => {
            const a = snap.val();
            if (!a) return;
            if (typeof a.modo_automatico === 'boolean') {
              operacaoAnual.modo = a.modo_automatico ? 'Automático' : 'Manual';
              syncOperacaoUI();
            }
            if (typeof a.estacao === 'string' && estacoesConfig[a.estacao]) {
              const estacaoConfirmada = !pedidoEstacaoPendente ||
                pedidoEstacaoPendente.ate < Date.now() ||
                a.estacao === pedidoEstacaoPendente.valor;
              if (estacaoConfirmada) {
                operacaoAnual.estacao = a.estacao;
                pedidoEstacaoPendente = null;
              }
              const seletorEstacao = document.getElementById('op-estacao');
              if (seletorEstacao && estacaoConfirmada) seletorEstacao.value = a.estacao;
            }
            if (typeof a.alarme === 'boolean') {
              sincronizarEstadoBotaoAlarme(
                a.alarme,
                typeof a.alarme_silenciado === 'boolean' ? a.alarme_silenciado : null
              );
            }
            const bomba = document.getElementById('op-bomba-circulacao');
            if (bomba && typeof a.bomba_circulacao === 'boolean') {
              const estadoConfirmado = !pedidoBombaPendente ||
                pedidoBombaPendente.ate < Date.now() ||
                (a.bomba_circulacao ? 'ON' : 'OFF') === pedidoBombaPendente.valor;
              if (estadoConfirmado) {
                bomba.checked = a.bomba_circulacao;
                estadoBombaESP32 = a.bomba_circulacao;
                operacaoAnual.bombaCirculacao = a.bomba_circulacao;
                pedidoBombaPendente = null;
              }
            }
            const ph = document.getElementById('op-dosagem-ph');
            if (ph) ph.checked = Boolean(a.ph_down || a.ph_up);
            const ec = document.getElementById('op-dosagem-ec');
            if (ec) ec.checked = Boolean(a.ec_a || a.ec_b);
            const homeBomba = document.getElementById('home-bomba-estado');
            if (homeBomba && typeof a.bomba_circulacao === 'boolean') homeBomba.textContent = a.bomba_circulacao ? 'Ligada' : 'Desligada';
            if (typeof a.bomba_circulacao === 'boolean') syncOperacaoUI();
            console.log('[Firebase] Estado dos actuadores recebido:', a);
          });

          // Configuração sazonal persistente (histórico e perfis por estação)
          dbRef.ref(FB_PATH + '/configuracao/estacoes').on('value', snap => {
            const configs = snap.val();
            if (configs && typeof configs === 'object') {
              Object.entries(configs).forEach(([nome, cfg]) => { if (estacoesConfig[nome] && cfg) Object.assign(estacoesConfig[nome], cfg); });
              try { localStorage.setItem('nft-estacoes-config', JSON.stringify(estacoesConfig)); } catch (_) {}
              console.log('[Firebase] Perfis sazonais carregados.');
            }
          });
          dbRef.ref(FB_PATH + '/operacaoAnual').on('value', snap => {
            const plano = snap.val();
            if (plano && typeof plano === 'object') {
              Object.assign(operacaoAnual, plano);
              if (Array.isArray(plano.intervalos)) operacaoAnual.intervalos = plano.intervalos;
              syncOperacaoUI();
              console.log('[Firebase] Plano anual carregado.');
            }
          });

          // Listener: sistema/setpoints
          dbRef.ref(FB_PATH + '/setpoints').on('value', snap => {
            const s = snap.val();
            if (!s) return;
            Object.assign(SP, s);
            if (estacoesConfig[estacaoActiva]) {
              estacoesConfig[estacaoActiva].setpoints = {...estacoesConfig[estacaoActiva].setpoints, ...s};
              try {
                localStorage.setItem('nft-estacoes-config', JSON.stringify(estacoesConfig));
              } catch (err) {
                console.error('Não foi possível guardar os setpoints sincronizados neste navegador:', err);
              }
            }
            atualizarCamposSetpoints();
            console.log('✅ Setpoints sincronizados:', SP);
          });

          dbRef.ref(FB_PATH + '/gsm/numero').on('value', snap => {
            const numero = snap.val();
            const inputNumero = document.getElementById('sp-gsm-num');
            if (typeof numero !== 'string' || !inputNumero) return;
            inputNumero.value = numero;
            try {
              localStorage.setItem('gsmNumeroOperador', numero);
            } catch (err) {
              console.error('Não foi possível actualizar o número GSM guardado neste navegador:', err);
            }
          });

          dbRef.ref(FB_PATH + '/gsm/status').on('value', snap => {
            gsmStatusAtual = snap.val();
            actualizarRelatorioGSMUI();
          });

          dbRef.ref(FB_PATH + '/gsm/relatorios').limitToLast(20).on('child_added', snap => {
            const relatorio = snap.val();
            if (!relatorio) return;
            gsmRelatorios.set(snap.key, relatorio);
            renderRelatoriosGSM();
          });

          dbRef.ref(FB_PATH + '/configuracao/intervaloLeituraSegundos').on('value', snap => {
            const valor = Number(snap.val());
            if (!Number.isInteger(valor) || valor < 5 || valor > 3600) return;
            intervaloLeituraSegundos = valor;
            actualizarCicloLeituraUI();
            try {
              localStorage.setItem('intervaloLeituraSegundos', String(valor));
            } catch (err) {
              console.error('Não foi possível guardar o ciclo de leituras sincronizado neste navegador:', err);
            }
          });

          carregarHistoricoFirebase();

          // Listener: sistema/alertas
          dbRef.ref(FB_PATH + '/alertas').limitToLast(1).on('child_added', snap => {
            const a = snap.val();
            if (!a) return;
            console.warn('🚨 Alerta do ESP32:', a);
          });
        }
      })
      .catch(err => {
        firebaseConnecting = false;
        firebaseConnected = false;
        atualizarEstadoConexao();
        console.error('❌ Erro de autenticação:', err);
        const stWifi = document.getElementById('st-wifi');
        if (stWifi) stWifi.textContent = 'A tentar ligar ao Firebase...';
        if (!silencioso) {
          alert('❌ Erro de autenticação anónima: ' + err.message +
                '\n\nVerifique se ativou "Anónimo" em Authentication no Firebase Console.');
          silencioso = true;
        }
        if (!firebaseRetryTimeout) {
          firebaseRetryTimeout = setTimeout(() => {
            firebaseRetryTimeout = null;
            ligarFirebase(true);
          }, 10000);
        }
      });
  } catch (e) {
    firebaseConnecting = false;
    firebaseConnected = false;
    atualizarEstadoConexao();
    console.error('❌ Erro ao ligar ao Firebase:', e);
    const stWifi = document.getElementById('st-wifi');
    if (stWifi) stWifi.textContent = 'A tentar ligar ao Firebase...';
    if (!silencioso) alert('❌ Erro ao ligar: ' + e.message);
    if (!firebaseRetryTimeout) {
      firebaseRetryTimeout = setTimeout(() => {
        firebaseRetryTimeout = null;
        ligarFirebase(true);
      }, 10000);
    }
  }
}

// ══════════════════════════════════════════════════════════════════
// ESTADO DE CONEXÃO / ALARMES
// ══════════════════════════════════════════════════════════════════
function silenciarAlarme() {
  if (!estadoBotaoAlarmeAtivo || alarmeSilenciado || pedidoSilenciarAlarme) return;
  if (!publicarComandoMQTT('silenciar_alarme', 'SILENCE')) return;
  pedidoSilenciarAlarme = true;
  atualizarIconeSilenciarAlarme();
  const status = document.getElementById('status-alarmes');
  if (status) status.textContent = 'A aguardar confirmação do ESP32';
  if (dbRef && firebaseConnected) dbRef.ref(FB_PATH + '/eventos/comandos').push({mensagem:'Pedido para silenciar alarme', timestamp:firebase.database.ServerValue.TIMESTAMP}).catch(console.error);
}

function sincronizarEstadoBotaoAlarme(ativo, silenciado = null) {
  const novoAlarme = ativo && !estadoBotaoAlarmeAtivo;
  estadoBotaoAlarmeAtivo = ativo;
  if (!ativo) {
    alarmeSilenciado = false;
    pedidoSilenciarAlarme = false;
  } else if (typeof silenciado === 'boolean') {
    alarmeSilenciado = silenciado;
    if (silenciado) pedidoSilenciarAlarme = false;
  } else if (novoAlarme) {
    alarmeSilenciado = false;
    pedidoSilenciarAlarme = false;
  }

  const banner = document.getElementById('banner-alerta');
  if (banner) banner.classList.toggle('silenciado', ativo && alarmeSilenciado);
  atualizarIconeSilenciarAlarme();
}

function atualizarIconeSilenciarAlarme() {
  const botao = document.getElementById('btn-silenciar-alarme');
  const icone = document.querySelector('#btn-silenciar-alarme .material-icon');
  const texto = document.getElementById('txt-silenciar-alarme');
  const silenciado = estadoBotaoAlarmeAtivo && alarmeSilenciado;
  const pendente = estadoBotaoAlarmeAtivo && pedidoSilenciarAlarme && !silenciado;

  if (icone) {
    icone.textContent = !estadoBotaoAlarmeAtivo
      ? 'notifications_active'
      : silenciado ? 'notifications_paused' : pendente ? 'hourglass_top' : 'volume_off';
  }
  if (texto) {
    texto.textContent = !estadoBotaoAlarmeAtivo
      ? 'Sem alarme'
      : silenciado ? 'Alarme silenciado' : pendente ? 'A silenciar…' : 'Silenciar alarme';
  }
  if (botao) {
    botao.disabled = !estadoBotaoAlarmeAtivo || silenciado || pendente;
    botao.classList.toggle('btn-danger', estadoBotaoAlarmeAtivo && !silenciado);
    botao.classList.toggle('btn-outline', !estadoBotaoAlarmeAtivo || silenciado);
    botao.setAttribute('aria-pressed', String(silenciado));
    botao.setAttribute('aria-busy', String(pendente));
  }
}

function atualizarEstadoConexao() {
  const badge = document.getElementById('badge-conexao');
  const txt = document.getElementById('txt-conexao');
  if (!badge || !txt) return;
  badge.className = esp32Online ? 'badge online' : 'badge offline';
  txt.textContent = esp32Online ? 'online' : 'offline';
  syncOperacaoUI();
}

// ══════════════════════════════════════════════════════════════════
// RELÓGIO
// ══════════════════════════════════════════════════════════════════
function actualizarRelogio() {
  const el = document.getElementById('hora-actual');
  if (el) el.textContent = new Date().toLocaleString('pt', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
setInterval(actualizarRelogio, 1000);
actualizarRelogio();

// ══════════════════════════════════════════════════════════════════
// OPERAÇÃO ANUAL
// ══════════════════════════════════════════════════════════════════
const operacaoAnual = {
  bombaCirculacao: false, dosagemPH: false, dosagemEC: false,
  modo: 'Automático', estacao: 'Primavera',
  janela: '06:00 – 21:00', volume: '250 L',
  intervaloDuracao: 15,
  intervalos: [...estacoesConfig.Primavera.periodos]
};

function obterMinutosHora(hora) {
  const [h, m] = String(hora || '00:00').split(':').map(Number);
  return h * 60 + m;
}

function verificarHorarioBomba() {
  if (operacaoAnual.modo === 'Manual') return Boolean(operacaoAnual.bombaCirculacao);
  const agora = new Date();
  const agoraMin = agora.getHours() * 60 + agora.getMinutes();
  const duracao = Math.max(1, Math.min(1440, Number(operacaoAnual.intervaloDuracao) || 15));
  return operacaoAnual.intervalos.some(slot => {
    const inicio = obterMinutosHora(slot);
    const decorrido = (agoraMin - inicio + 1440) % 1440;
    return decorrido < duracao;
  });
}

function renderPeriodosIrrigacao() {
  const wrapper = document.getElementById('periodos-irrigacao-wrapper');
  if (!wrapper) return;
  const count = Math.max(1, Math.min(12, Number(document.getElementById('num-irrigacoes')?.value || 3)));
  const selec = estacoesConfig[estacaoActiva]?.periodos || ['06:00', '12:00', '18:00'];
  wrapper.innerHTML = Array.from({ length: count }, (_, i) => {
    const valor = selec[i] || '06:00';
    return `<div class="sp-row"><label>Período ${i + 1}</label>
      <input class="sp-input" type="time" id="periodo-${i + 1}" value="${valor}"></div>`;
  }).join('');
}

function renderOperacaoSlots() {
  const container = document.getElementById('op-slots-container');
  if (!container) return;
  const total = Math.max(1, Math.min(12, Number(document.getElementById('op-num-intervalos')?.value || operacaoAnual.intervalos.length || 3)));
  const slots = operacaoAnual.intervalos && operacaoAnual.intervalos.length ? [...operacaoAnual.intervalos] : ['06:00', '12:00', '18:00'];
  const valores = Array.from({ length: total }, (_, i) => slots[i] || '06:00');
  operacaoAnual.intervalos = [...valores];
  container.innerHTML = valores.map((v, i) =>
    `<div class="slot-box"><label>Intervalo ${i + 1}</label>
     <input type="time" id="op-slot-${i + 1}" value="${v}"></div>`).join('');
}

function syncOperacaoUI() {
  operacaoAnual.modo = operacaoAnual.modo === 'Manual' ? 'Manual' : 'Automático';
  const ids = { bombaCirculacao: 'op-bomba-circulacao', dosagemPH: 'op-dosagem-ph', dosagemEC: 'op-dosagem-ec' };
  Object.entries(ids).forEach(([key, id]) => {
    const el = document.getElementById(id);
    if (el && !(key === 'bombaCirculacao' && pedidoBombaPendente && pedidoBombaPendente.ate > Date.now())) {
      el.checked = operacaoAnual[key];
    }
  });
  const estacao = document.getElementById('op-estacao');
  if (estacao) estacao.value = operacaoAnual.estacao;
  const homeEstacao = document.getElementById('home-estacao-nome');
  if (homeEstacao) homeEstacao.textContent = operacaoAnual.estacao || 'Primavera';
  const numInt = document.getElementById('op-num-intervalos');
  if (numInt) numInt.value = operacaoAnual.intervalos?.length || 3;
  renderOperacaoSlots();

  const modo = document.getElementById('op-modo');
  const janela = document.getElementById('op-janela');
  const volume = document.getElementById('op-volume');
  const volumeLitros = obterVolumeEmLitros(operacaoAnual.volume);
  if (modo) modo.value = operacaoAnual.modo;
  if (janela) janela.value = operacaoAnual.janela;
  if (volume) volume.value = volumeLitros === null ? '' : String(volumeLitros);

  const modoValor = document.getElementById('op-modo-valor');
  const cicloValor = document.getElementById('op-ciclo-valor');
  const janelaValor = document.getElementById('op-janela-valor');
  const volumeValor = document.getElementById('op-volume-valor');
  if (modoValor) modoValor.textContent = operacaoAnual.modo;
  if (cicloValor) cicloValor.textContent = `${operacaoAnual.intervaloDuracao} min`;
  if (janelaValor) janelaValor.textContent = operacaoAnual.janela;
  if (volumeValor) volumeValor.textContent = volumeLitros === null ? operacaoAnual.volume : `${volumeLitros} L`;

  const bombaLigada = typeof estadoBombaESP32 === 'boolean'
    ? estadoBombaESP32
    : verificarHorarioBomba();
  const bombaToggle = document.getElementById('op-bomba-circulacao');
  const botaoBomba = document.getElementById('btn-operacao-bomba');
  const textoBotaoBomba = document.getElementById('txt-operacao-bomba');
  const remotoDisponivel = mqttConnected || firebaseConnected;
  const controlesRemotos = document.querySelectorAll('#sec-operacao-anual .op-buttons button, #op-dosagem-ph, #op-dosagem-ec');
  controlesRemotos.forEach(controle => {
    controle.disabled = !remotoDisponivel || (controle === botaoBomba && operacaoAnual.modo !== 'Manual');
  });
  if (bombaToggle) bombaToggle.disabled = operacaoAnual.modo !== 'Manual' || !remotoDisponivel;
  if (botaoBomba) {
    const bombaLigada = typeof estadoBombaESP32 === 'boolean'
      ? estadoBombaESP32
      : Boolean(operacaoAnual.bombaCirculacao);
    botaoBomba.disabled = operacaoAnual.modo !== 'Manual' || !remotoDisponivel;
    if (textoBotaoBomba) textoBotaoBomba.textContent = bombaLigada ? 'Desligar bomba' : 'Ligar bomba';
  }
  const status = operacaoAnual.modo === 'Manual'
    ? (bombaLigada ? 'Modo manual: bomba ligada' : 'Modo manual: bomba desligada')
    : (bombaLigada ? 'Bomba ligada' : 'Bomba desligada');
  const badge = document.getElementById('op-status-pill');
  if (badge) {
    badge.textContent = !remotoDisponivel
      ? 'Sem ligação MQTT/Firebase — operações remotas indisponíveis'
      : !esp32Online
        ? 'Ligação ao servidor activa — aguarda confirmação do ESP32'
        : status;
    badge.style.background = bombaLigada ? 'rgba(26,66,47,0.28)' : 'rgba(217,119,6,0.12)';
    badge.style.color = bombaLigada ? 'var(--green)' : 'var(--yellow)';
  }
}

function obterVolumeEmLitros(valor) {
  const correspondencia = String(valor ?? '').trim().replace(',', '.').match(/^(\d+(?:\.\d+)?)\s*(?:L|litros?)?$/i);
  if (!correspondencia) return null;
  const volume = Number(correspondencia[1]);
  return Number.isFinite(volume) && volume > 0 ? volume : null;
}

function guardarOperacaoAnual() {
  const estacao = document.getElementById('op-estacao');
  const modo = document.getElementById('op-modo');
  const janela = document.getElementById('op-janela');
  const volume = document.getElementById('op-volume');
  const numInt = document.getElementById('op-num-intervalos');
  if (volume && !volume.reportValidity()) return;
  if (estacao) operacaoAnual.estacao = estacao.value;
  if (modo) operacaoAnual.modo = modo.value;
  if (janela) operacaoAnual.janela = janela.value;
  if (volume) {
    operacaoAnual.volume = `${Number(volume.value)} L`;
  }
  const total = Math.max(1, Math.min(12, Number(numInt?.value || operacaoAnual.intervalos.length || 3)));
  operacaoAnual.intervalos = Array.from({ length: total }, (_, i) => {
    const el = document.getElementById(`op-slot-${i + 1}`);
    return el && el.value ? el.value : '06:00';
  });
  syncOperacaoUI();
  const plano = JSON.parse(JSON.stringify(operacaoAnual));
  guardarPlanoOperacao(plano);
  publicarConfiguracaoOperacaoMQTT();
  guardarSetpointsEstacaoActiva();
  alert(`✅ Plano anual e horários guardados ${firebaseConnected ? 'no Firebase' : 'localmente'}.`);
}

function guardarPlanoOperacao(plano = operacaoAnual) {
  try {
    localStorage.setItem('nft-operacao-anual', JSON.stringify(plano));
  } catch (err) {
    console.error('Não foi possível guardar o plano neste navegador:', err);
  }
  if (!dbRef || !firebaseConnected) return;
  const operacao = {
    modo: plano.modo === 'Manual' ? 'MANUAL' : 'AUTO',
    estacao: plano.estacao,
    horarios: (plano.intervalos || []).join(','),
    duracao: Number(plano.intervaloDuracao) || 15
  };
  dbRef.ref(FB_PATH + '/operacaoAnual').set({...plano, actualizadoEm: firebase.database.ServerValue.TIMESTAMP})
    .catch(e => console.error('[Firebase] Plano anual não guardado:', e));
  dbRef.ref(FB_PATH + '/configuracao/operacao').set({...operacao, actualizadoEm: firebase.database.ServerValue.TIMESTAMP})
    .catch(e => console.error('[Firebase] Configuração de operação não guardada:', e));
}

function guardarSetpointsEstacaoActiva() {
  const cfg = estacoesConfig[operacaoAnual.estacao];
  if (!cfg) return;
  if (dbRef && firebaseConnected) {
    dbRef.ref(FB_PATH + '/setpoints').set(cfg.setpoints)
      .catch(e => console.error('[Firebase] Setpoints da estação não guardados:', e));
  }
}

function publicarConfiguracaoOperacaoMQTT() {
  if (!mqttClient || !mqttConnected) {
    console.warn('[MQTT] Configuração guardada; será enviada ao ESP32 quando MQTT ligar.');
    return;
  }
  const modo = operacaoAnual.modo === 'Manual' ? 'MANUAL' : 'AUTO';
  const duracao = Math.max(1, Math.min(1440, Number(operacaoAnual.intervaloDuracao) || 15));
  const horarios = (operacaoAnual.intervalos || []).join(',');
  const setpoints = estacoesConfig[operacaoAnual.estacao]?.setpoints || SP;
  const valoresSetpoints = [
    setpoints.ph_min, setpoints.ph_max, setpoints.ph_crit_l, setpoints.ph_crit_h,
    setpoints.ec_min, setpoints.ec_max, setpoints.ec_crit_l, setpoints.ec_crit_h,
    setpoints.t_max, setpoints.t_crit, setpoints.t_dose_ph, setpoints.t_dose_ec
  ].join(',');
  pedidoEstacaoPendente = {
    valor: operacaoAnual.estacao,
    ate: Date.now() + 8000
  };
  publicarComandoMQTT(
    'config_operacao',
    `${modo};${operacaoAnual.estacao};${duracao};${horarios};${valoresSetpoints}`,
    true
  );
}

function acionarBomba(tipo) {
  const comandos = {
    bombaCirculacao: { nome: 'bomba_circulacao', valor: !Boolean(operacaoAnual.bombaCirculacao), label: 'bomba de circulação' },
    dosagemPH: { nome: 'dosagem_ph', valor: 'START', label: 'pulso de dosagem pH' },
    dosagemEC: { nome: 'dosagem_ec', valor: 'START', label: 'pulso de dosagem EC' }
  };
  const c = comandos[tipo];
  if (!c) return;
  if (!mqttConnected && (!dbRef || !firebaseConnected)) {
    alert('Não há ligação MQTT nem Firebase. Não é possível executar operações remotas neste momento.');
    return;
  }
  if (tipo === 'bombaCirculacao' && operacaoAnual.modo !== 'Manual') {
    alert('A bomba é controlada pelos horários no modo automático. Mude para Manual para controlá-la directamente.');
    return;
  }
  if (tipo === 'bombaCirculacao') {
    c.valor = estadoBombaESP32 === true || (estadoBombaESP32 === null && operacaoAnual.bombaCirculacao) ? 'OFF' : 'ON';
    operacaoAnual.bombaCirculacao = c.valor === 'ON';
    estadoBombaESP32 = operacaoAnual.bombaCirculacao;
  }
  if (publicarComandoMQTT(c.nome, c.valor)) {
    if (dbRef && firebaseConnected) dbRef.ref(FB_PATH + '/eventos/comandos').push({comando:c.nome, valor:c.valor, timestamp:firebase.database.ServerValue.TIMESTAMP}).catch(e => console.error('[Firebase] Log de comando falhou:', e));
    console.log(`[MQTT] Pedido para ${c.label}:`, c.valor);
    syncOperacaoUI();
  }
}
function aplicarPerfilEstacao(estacao) {
  if (!estacoesConfig[estacao]) return;
  carregarConfigEstacao(estacao);
  guardarPlanoOperacao();
  guardarSetpointsEstacaoActiva();
  publicarConfiguracaoOperacaoMQTT();
  try { localStorage.setItem('nft-operacao-anual', JSON.stringify(operacaoAnual)); } catch (err) {
    console.error('Não foi possível guardar a estação neste navegador:', err);
  }
}

// ══════════════════════════════════════════════════════════════════
// EVENT LISTENERS DE ARRANQUE
// ══════════════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', () => {
  atualizarEstadoConexao();
  sincronizarEstadoBotaoAlarme(false, false);
  actualizarRelatorioGSMUI();
  renderRelatoriosGSM();
  setInterval(actualizarRelatorioGSMUI, 15000);

  try {
    const valorLocal = Number(localStorage.getItem('intervaloLeituraSegundos'));
    if (Number.isInteger(valorLocal) && valorLocal >= 5 && valorLocal <= 3600) {
      intervaloLeituraSegundos = valorLocal;
    }
  } catch (err) {
    console.error('Não foi possível carregar o ciclo de leituras deste navegador:', err);
  }
  actualizarCicloLeituraUI();

  const inputNumeroGSM = document.getElementById('sp-gsm-num');
  if (inputNumeroGSM) {
    try {
      const numeroGuardado = localStorage.getItem('gsmNumeroOperador');
      if (numeroGuardado) inputNumeroGSM.value = numeroGuardado;
    } catch (err) {
      console.error('Não foi possível carregar o número GSM guardado neste navegador:', err);
    }
  }

  // Inputs Firebase: pré-preencher com valores por defeito
  const inputKey = document.getElementById('fb-apikey');
  const inputUrl = document.getElementById('fb-url');
  if (inputKey && !inputKey.value) inputKey.value = FB_API_KEY;
  if (inputUrl && !inputUrl.value) inputUrl.value = FB_DB_URL;

  // Toggles de operação
  const opToggleMap = {
    'op-bomba-circulacao': 'bombaCirculacao',
    'op-dosagem-ph': 'dosagemPH',
    'op-dosagem-ec': 'dosagemEC'
  };
  Object.entries(opToggleMap).forEach(([id, key]) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', () => {
      if (key === 'bombaCirculacao') {
        const pedido = el.checked ? 'ON' : 'OFF';
        operacaoAnual.bombaCirculacao = el.checked;
        pedidoBombaPendente = { valor: pedido, ate: Date.now() + 8000 };
        if (!publicarComandoMQTT('bomba_circulacao', pedido)) {
          el.checked = Boolean(estadoBombaESP32 ?? operacaoAnual.bombaCirculacao);
          operacaoAnual.bombaCirculacao = el.checked;
          return;
        }
        if (dbRef && firebaseConnected) dbRef.ref(FB_PATH + '/eventos/comandos').push({comando:'bomba_circulacao', valor:pedido, timestamp:firebase.database.ServerValue.TIMESTAMP}).catch(console.error);
      } else {
        // As dosagens são comandos de pulso, não interruptores contínuos.
        el.checked = false;
        if (key === 'dosagemPH') acionarBomba('dosagemPH');
        if (key === 'dosagemEC') acionarBomba('dosagemEC');
      }
      syncOperacaoUI();
    });
  });

  const estacaoEl = document.getElementById('op-estacao');
  if (estacaoEl) estacaoEl.addEventListener('change', e => aplicarPerfilEstacao(e.target.value));

  const modoEl = document.getElementById('op-modo');
  if (modoEl) modoEl.addEventListener('change', e => {
    operacaoAnual.modo = e.target.value;
    syncOperacaoUI();
    guardarPlanoOperacao();
    publicarConfiguracaoOperacaoMQTT();
  });

  // Datas padrão para filtro histórico
  const formatarDataLocal = data => {
    const ano = data.getFullYear();
    const mes = String(data.getMonth() + 1).padStart(2, '0');
    const dia = String(data.getDate()).padStart(2, '0');
    return `${ano}-${mes}-${dia}`;
  };
  const hoje = formatarDataLocal(new Date());
  const inicioHistorico = formatarDataLocal(new Date(Date.now() - HISTORICO_JANELA_MS));
  const dIni = document.getElementById('data-ini');
  const dFim = document.getElementById('data-fim');
  if (dIni) {
    dIni.value = inicioHistorico;
    dIni.min = inicioHistorico;
    dIni.max = hoje;
  }
  if (dFim) {
    dFim.value = hoje;
    dFim.min = inicioHistorico;
    dFim.max = hoje;
  }
  setInterval(() => filtrarHistorico(false), 60 * 1000);

  // MQTT controla em tempo real; Firebase mantém histórico, setpoints e configurações.
  try { const localCfg = JSON.parse(localStorage.getItem('nft-estacoes-config') || 'null'); if (localCfg) Object.entries(localCfg).forEach(([n,c]) => { if (estacoesConfig[n]) Object.assign(estacoesConfig[n], c); }); } catch (_) {}
  try { const localPlano = JSON.parse(localStorage.getItem('nft-operacao-anual') || 'null'); if (localPlano) Object.assign(operacaoAnual, localPlano); } catch (_) {}
  carregarConfigEstacao(estacoesConfig[operacaoAnual.estacao] ? operacaoAnual.estacao : 'Primavera');
  ligarMQTT();
  ligarFirebase(true);
  window.addEventListener('online', () => {
    if (!firebaseConnected) ligarFirebase(true);
  });
  syncOperacaoUI();
  renderPeriodosIrrigacao();
});