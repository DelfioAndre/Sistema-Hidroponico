// ═══════════════════════════════════════════════════════════════════════════
// FIRMWARE — Sistema Automático de Monitorização e Controlo NFT
// ───────────────────────────────────────────────────────────────────────────
// Autor      : Délfio André
// Curso      : Engenharia Electrónica e Telecomunicações — 5.º Ano
// Instituição: Universidade Rovma
// Local      : Nampula, Moçambique
// Ano        : 2026
// ───────────────────────────────────────────────────────────────────────────
// Hardware   : ESP32 DOIT DevKit V1 (30 pinos)
// Sensores   : pH-4502C (GPIO34) | Sensor EC (GPIO35) | DS18B20 (GPIO4)
// Actuadores : 5 Bombas peristálticas via módulos relé
// IHM Local  : LCD 16×2 I2C PCF8574 (GPIO21/22) + 2 Botões (GPIO36/39)
// Comunicação: MQTT (controlo em tempo real) + Firebase RTDB (histórico/configuração) + GSM
// ───────────────────────────────────────────────────────────────────────────
// Bibliotecas necessárias (instalar via Library Manager do Arduino IDE):
//   1. Firebase_ESP_Client  — by Mobizt
//   2. DallasTemperature    — by Miles Burton
//   3. OneWire              — by Paul Stoffregen
//   4. LiquidCrystal_I2C   — by Frank de Brabander
// ═══════════════════════════════════════════════════════════════════════════



// ── BIBLIOTECAS ─────────────────────────────────────────────────────────────
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <Firebase_ESP_Client.h>
#include "addons/RTDBHelper.h"    // Auxiliar do Realtime Database
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Wire.h>
#include <time.h>
#include <stdlib.h>
// NOTA: LiquidCrystal_I2C mostra aviso de arquitectura AVR no ESP32
// mas funciona correctamente. O aviso pode ser ignorado.
#include <LiquidCrystal_I2C.h>

// ── PROTÓTIPOS DE FUNÇÕES ────────────────────────────────────────────────────
// Necessário declarar antes do setup() para evitar erros de compilação
void IRAM_ATTR ISR_BtnA();
void IRAM_ATTR ISR_BtnB();
void tarefaControlo(void *param);
void tarefaBotoes(void *param);
void tarefaAgendamentoBomba(void *param);
void tarefaComunicacao(void *param);
float lerPH();
float lerEC();
float lerTemperatura();
void controlarPH(float ph);
void controlarEC(float ec);
void verificarAlarmes(float ph, float ec, float temp);
void actualizarLCD(float ph, float ec, float temp);
void lcdMensagem(const char* linha1, const char* linha2);
void lcdMensagem(const char* linha1, String linha2);
void enviarFirebase(float ph, float ec, float temp, bool alarme);
void lerSetpointsFirebase();
bool gsmPronto();
void diagnosticarGSM();
String executarComandoGSM(const String &comando, unsigned long esperaMs);
void enviarSMS(float ph, float ec, float temp);
void processarComandosFirebase(float ph, float ec, float temp);
void publicarEstadoActuadores();
void enviarSMSTeste(String numero, String requestId);
void tarefaMQTT(void *param);
void mqttCallback(char* topic, byte* payload, unsigned int length);
void conectarMQTT();
void publicarEstadoMQTT();
void publicarRespostaMQTT(const String &mensagem);
void executarComandoMQTT(String topico, String payload);
void actualizarBombaAgendada();
void definirBombaCirculacaoManual(bool ligar);
void cancelarOverrideBomba();
void lerConfiguracaoOperacaoFirebase();
bool aplicarSetpointsOperacaoCSV(String valoresCSV);

// ═══════════════════════════════════════════════════════════════════════════
// CONFIGURAÇÕES — ALTERAR CONFORME O SEU AMBIENTE
// ═══════════════════════════════════════════════════════════════════════════

// ── Wi-Fi ───────────────────────────────────────────────────────────────────
//#define WIFI_SSID       "Home-Nation"
//#define WIFI_PASSWORD   "123456788"
//#define WIFI_SSID       "HUAWEI P10 lite"
//#define WIFI_PASSWORD   "piorinho"
#define WIFI_SSID       "Home-Nation"
#define WIFI_PASSWORD   "ovvx2646Ds.c"
//#define WIFI_SSID       "AFDC-NAMPULA"
//#define WIFI_PASSWORD   "26215255"

// ── Firebase ────────────────────────────────────────────────────────────────
// Obter em: console.firebase.google.com → Projecto → Definições → API Web
#define FIREBASE_API_KEY   "AIzaSyD-lfrEElCMTxDoQLLJWLcndA4MZaf5xo4"
#define FIREBASE_DB_URL    "https://sistema-hidroponico-92e17-default-rtdb.europe-west1.firebasedatabase.app/"
// Caminho raiz dos dados no Firebase
#define FB_PATH            "sistema"

// ── MQTT (exemplo com HiveMQ Cloud; preencher com os dados do broker) ───────
#define MQTT_HOST "broker.freemqtt.com"
#define MQTT_PORT 8883
#define MQTT_USER "freemqtt"
#define MQTT_PASSWORD "public"
#define MQTT_BASE "nft/prototipo-atlas-7f3a92"

// ── GSM ─────────────────────────────────────────────────────────────────────
// Número do operador com prefixo internacional de Moçambique
#define GSM_NUMERO_OPERADOR  "+25876817097"

// ── Identificação do sistema ─────────────────────────────────────────────────
#define SISTEMA_ID  "NFT_NAMPULA_001"

// ═══════════════════════════════════════════════════════════════════════════
// PINOS GPIO — NÃO ALTERAR SEM VERIFICAR COMPATIBILIDADE
// ═══════════════════════════════════════════════════════════════════════════
#define PIN_PH          34   // ADC1_CH6 — Módulo pH-4502C (saída Po)
                             // ATENÇÃO: requer divisor 2×10kΩ (5V→2.5V)
#define PIN_EC          35   // ADC1_CH7 — Sensor EC (saída analógica)
#define PIN_TEMP         4    // OneWire  — Sensor DS18B20

// Relés (activos em LOW — bomba liga quando GPIO = LOW)
#define PIN_RELE_BOMBA  25   // Bomba de circulação NFT
#define PIN_RELE_PH_DN  26   // Bomba pH Down (ácido fosfórico 10%)
#define PIN_RELE_PH_UP  27   // Bomba pH Up   (KOH 10%)
#define PIN_RELE_EC_A   14   // Bomba nutrientes EC — Parte A
#define PIN_RELE_EC_B   12   // Bomba nutrientes EC — Parte B

// LCD 16×2 I2C
#define PIN_LCD_SDA     21
#define PIN_LCD_SCL     22
#define LCD_ENDERECO  0x27   // Endereço I2C do módulo PCF8574 (0x27 ou 0x3F)

// Botões do LCD (ligação activa em LOW; pull-up interno)
#define PIN_BTN_A       18   // Ligar/desligar bomba de circulação
#define PIN_BTN_B       19   // Silenciar alarme
#define LCD_PAGINA_INTERVALO_MS 2000

// LED indicador de alarme
#define PIN_LED_ALARM    2   // LED onboard do DevKit V1

// GSM UART2
#define PIN_GSM_RX      16   // UART2 RX ← TX do SIM800L/SIM900A
#define PIN_GSM_TX      17   // UART2 TX → RX do SIM800L/SIM900A

// ═══════════════════════════════════════════════════════════════════════════
// SETPOINTS E LIMIARES DE CONTROLO
// (podem ser actualizados remotamente via Firebase)
// ═══════════════════════════════════════════════════════════════════════════
float PH_MIN    = 5.6;   // pH mínimo — pH Up activa abaixo deste valor
float PH_MAX    = 6.0;   // pH máximo — pH Down activa acima deste valor
float PH_CRIT_L = 5.0;   // pH crítico inferior — alarme + SMS
float PH_CRIT_H = 7.5;   // pH crítico superior — alarme + SMS

float EC_MIN    = 1.2;   // EC mínima (mS/cm) — nutrientes activam abaixo
float EC_MAX    = 1.8;   // EC máxima (mS/cm) — alerta acima
float EC_CRIT_L = 0.5;   // EC crítica inferior — alarme + SMS
float EC_CRIT_H = 3.0;   // EC crítica superior — alarme + SMS

float T_MAX     = 24.0;  // Temperatura máxima normal (°C)
float T_CRIT    = 30.0;  // Temperatura crítica — alarme + SMS

int   T_DOSE_PH = 3;     // Duração da dosagem de pH (segundos)
int   T_DOSE_EC = 5;     // Duração da dosagem de EC (segundos)

// Ciclo de controlo
#define CICLO_MS  10000  // Intervalo entre leituras (10 000 ms = 10 s)
#define DURACAO_OVERRIDE_BOMBA_MINUTOS 10UL  // Ajustar duração do comando manual
#define VERIFICACAO_HORARIO_BOMBA_MS 500UL   // Resposta ao horário em até 1 segundo

// ═══════════════════════════════════════════════════════════════════════════
// COEFICIENTES DE CALIBRAÇÃO
// (ajustar após calibração com soluções de referência)
// ═══════════════════════════════════════════════════════════════════════════
// pH = m_ph * leituraADC + b_ph
// Calcular com: tampão pH 4,0 e tampão pH 7,0
// Fórmula: m_ph = (7.0 - 4.0) / (ADC_pH7 - ADC_pH4)
//          b_ph = 7.0 - m_ph * ADC_pH7
float m_ph = -0.0034;    // Declive (exemplo — recalcular na calibração)
float b_ph =  17.0;      // Intercepção (exemplo — recalcular na calibração)

// EC = m_ec * leituraADC  (com compensação de temperatura posterior)
// Calcular com: solução de referência KCl 1,413 mS/cm a 25 °C
// Fórmula: m_ec = 1.413 / ADC_ref
float m_ec = 0.00488;    // Declive (exemplo — recalcular na calibração)

// ═══════════════════════════════════════════════════════════════════════════
// VARIÁVEIS GLOBAIS
// ═══════════════════════════════════════════════════════════════════════════
float valorPH    = 0.0;
float valorEC    = 0.0;
float valorTemp  = 0.0;

bool  alarmeActivo = false;
bool  wifiOK       = false;
bool  firebaseOK   = false;
volatile bool mqttOK = false;
volatile bool alarmeSilenciado = false;
volatile bool dosagemEmCurso = false;
volatile bool estadoBombaCirculacao = false;
volatile bool bombaOverrideAtivo = false;
volatile uint32_t instanteOverrideBomba = 0;
volatile bool modoAutomatico = true;
portMUX_TYPE mutexBombaCirculacao = portMUX_INITIALIZER_UNLOCKED;
String estacaoOperacao = "Primavera";
String horariosOperacaoCSV = "06:00,12:00,18:00";
volatile int duracaoOperacaoMinutos = 15;
bool ntpConfigurado = false;
bool  estadoPHDown = false, estadoPHUp = false, estadoECA = false, estadoECB = false;
String ultimoPedidoSMSTeste = "";
bool ultimoEstadoAlarmePublicado = false;

int paginaLCD = 0;

// Anti-debounce para botões
volatile unsigned long ultimoPressA = 0;
volatile unsigned long ultimoPressB = 0;
#define DEBOUNCE_MS  50
struct EventoBotao {
  uint8_t botao;
};
QueueHandle_t filaEventosBotoes = NULL;

// Mutex FreeRTOS para acesso seguro às variáveis globais entre núcleos
SemaphoreHandle_t mutexDados;

// ── OBJECTOS DAS BIBLIOTECAS ─────────────────────────────────────────────────
OneWire           oneWireBus(PIN_TEMP);
DallasTemperature ds18b20(&oneWireBus);
LiquidCrystal_I2C lcd(LCD_ENDERECO, 16, 2);

FirebaseData      fbData;
FirebaseAuth      fbAuth;
FirebaseConfig    fbConfig;

HardwareSerial    gsmSerial(2);  // UART2 para SIM800L/SIM900A
WiFiClientSecure  mqttTLS;
PubSubClient      mqttClient(mqttTLS);
unsigned long     ultimoMQTTReconnect = 0;
unsigned long     ultimoEstadoMQTTPublicado = 0;
String            mqttUltimoRequestSMS = "";


// ═══════════════════════════════════════════════════════════════════════════
// SETUP — INICIALIZAÇÃO DO SISTEMA
// ═══════════════════════════════════════════════════════════════════════════
void setup() {
  Serial.begin(115200);
  Serial.println("\n[SISTEMA] A iniciar monitorização NFT...");

  // ── 1. Configurar GPIO ──────────────────────────────────────────────────
  analogReadResolution(12);
  analogSetPinAttenuation(PIN_PH, ADC_11db);
  analogSetPinAttenuation(PIN_EC, ADC_11db);

  // Relés: OUTPUT, iniciar em HIGH (relé aberto = bomba desligada)
  int relesPinos[] = {PIN_RELE_BOMBA, PIN_RELE_PH_DN,
                      PIN_RELE_PH_UP, PIN_RELE_EC_A, PIN_RELE_EC_B};
  for (int p : relesPinos) {
    pinMode(p, OUTPUT);
    digitalWrite(p, HIGH);  // HIGH = relé aberto = bomba desligada (segurança)
  }
  // LED de alarme
  pinMode(PIN_LED_ALARM, OUTPUT);
  digitalWrite(PIN_LED_ALARM, LOW);
  // Botões activos em LOW, ligados entre o GPIO e GND.
  pinMode(PIN_BTN_A, INPUT_PULLUP);
  pinMode(PIN_BTN_B, INPUT_PULLUP);

  // ── 2. Inicializar I2C e LCD ────────────────────────────────────────────
  Wire.begin(PIN_LCD_SDA, PIN_LCD_SCL);
  lcd.init();
  lcd.backlight();
  lcdMensagem("Sistema NFT", "A iniciar...");

  // ── 3. Inicializar sensor DS18B20 ───────────────────────────────────────
  ds18b20.begin();
  ds18b20.setResolution(12);  // 12 bits = precisão de 0.0625°C

  // ── 4. Inicializar UART2 para GSM ───────────────────────────────────────
  gsmSerial.begin(9600, SERIAL_8N1, PIN_GSM_RX, PIN_GSM_TX);
  delay(1000);
  diagnosticarGSM();

  // ── 5. Ligar ao Wi-Fi ───────────────────────────────────────────────────
  lcdMensagem("A ligar WiFi...", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  int tentativas = 0;
  while (WiFi.status() != WL_CONNECTED && tentativas < 30) {
    delay(500);
    tentativas++;
  }
  wifiOK = (WiFi.status() == WL_CONNECTED);
  if (wifiOK) {
    Serial.println("[WiFi] Ligado.");
    lcdMensagem("WiFi OK!", WiFi.localIP().toString());
    configTime(7200, 0, "pool.ntp.org", "time.google.com");
    ntpConfigurado = true;
  } else {
    Serial.println("[WiFi] Sem ligação. Modo local activo.");
    lcdMensagem("WiFi FALHOU", "Modo local");
  }
  delay(1500);

  // ── 6. Inicializar Firebase ─────────────────────────────────────────────
  if (wifiOK) {
    fbConfig.api_key        = FIREBASE_API_KEY;
    fbConfig.database_url   = FIREBASE_DB_URL;
    // Autenticação anónima (para protótipo)
    // Para produção: usar fbAuth.user.email e fbAuth.user.password
    Firebase.signUp(&fbConfig, &fbAuth, "", "");
    Firebase.begin(&fbConfig, &fbAuth);
    Firebase.reconnectWiFi(true);
    // Aguardar token de autenticação
    int espera = 0;
    while (!Firebase.ready() && espera < 20) {
      delay(500); espera++;
    }
    firebaseOK = Firebase.ready();
    if (firebaseOK) {
      Serial.println("[Firebase] Ligado.");
      lcdMensagem("Firebase OK!", "Sistema pronto");
      // Registar arranque no Firebase
      Firebase.RTDB.setString(&fbData, FB_PATH"/estado", "online");
      Firebase.RTDB.setString(&fbData, FB_PATH"/id", SISTEMA_ID);
      lerSetpointsFirebase();  // Carregar setpoints guardados
    } else {
      Serial.println("[Firebase] Sem ligação.");
      lcdMensagem("Firebase FALHOU", "Modo local");
    }
    delay(1500);
  }

  // ── 7. Criar mutex FreeRTOS ─────────────────────────────────────────────
  mutexDados = xSemaphoreCreateMutex();

  // ── 8. Iniciar a bomba desligada; o modo automático aplica o plano horário.
  digitalWrite(PIN_RELE_BOMBA, HIGH);
  estadoBombaCirculacao = false;

  // ── 9. Configurar botões e tarefa de interpretação dos eventos ───────────
  filaEventosBotoes = xQueueCreate(8, sizeof(EventoBotao));
  if (filaEventosBotoes != NULL &&
      xTaskCreatePinnedToCore(tarefaBotoes, "Botoes", 2048,
                              NULL, 3, NULL, 0) == pdPASS) {
    attachInterrupt(digitalPinToInterrupt(PIN_BTN_A), ISR_BtnA, FALLING);
    attachInterrupt(digitalPinToInterrupt(PIN_BTN_B), ISR_BtnB, FALLING);
  } else {
    filaEventosBotoes = NULL;
    Serial.println("[BOTÕES] ERRO: não foi possível iniciar os botões.");
  }

  // ── 10. Criar tarefas FreeRTOS nos dois núcleos ─────────────────────────
  // Core 0: sensores, controlo, LCD (tempo real)
  xTaskCreatePinnedToCore(tarefaControlo, "Controlo",
                          8192, NULL, 2, NULL, 0);
  xTaskCreatePinnedToCore(tarefaAgendamentoBomba, "AgendaBomba",
                          4096, NULL, 2, NULL, 0);
  // Core 1: Firebase, GSM (comunicação)
  xTaskCreatePinnedToCore(tarefaComunicacao, "Comunicacao",
                          8192, NULL, 1, NULL, 1);
  // Cliente MQTT independente: mantém a ligação responsiva a comandos remotos.
  xTaskCreatePinnedToCore(tarefaMQTT, "MQTT", 6144, NULL, 2, NULL, 1);

  Serial.println("[SISTEMA] Pronto.");
  lcdMensagem("Sistema activo", "pH EC Temp ON");
  delay(1000);
}

// Loop principal não utilizado — lógica nas tarefas FreeRTOS
void loop() {
  vTaskDelay(portMAX_DELAY);
}


// ═══════════════════════════════════════════════════════════════════════════
// ROTINAS DE SERVIÇO DE INTERRUPÇÃO DOS BOTÕES (ISR)
// ═══════════════════════════════════════════════════════════════════════════
void IRAM_ATTR ISR_BtnA() {
  unsigned long agora = millis();
  if (agora - ultimoPressA > DEBOUNCE_MS) {
    ultimoPressA = agora;
    if (filaEventosBotoes != NULL) {
      EventoBotao evento = {1};
      BaseType_t tarefaDespertada = pdFALSE;
      xQueueSendFromISR(filaEventosBotoes, &evento, &tarefaDespertada);
      if (tarefaDespertada == pdTRUE) portYIELD_FROM_ISR();
    }
  }
}

void IRAM_ATTR ISR_BtnB() {
  unsigned long agora = millis();
  if (agora - ultimoPressB > DEBOUNCE_MS) {
    ultimoPressB = agora;
    if (filaEventosBotoes != NULL) {
      EventoBotao evento = {2};
      BaseType_t tarefaDespertada = pdFALSE;
      xQueueSendFromISR(filaEventosBotoes, &evento, &tarefaDespertada);
      if (tarefaDespertada == pdTRUE) portYIELD_FROM_ISR();
    }
  }
}

void tarefaBotoes(void *param) {
  while (true) {
    EventoBotao evento;
    if (xQueueReceive(filaEventosBotoes, &evento, portMAX_DELAY) == pdTRUE) {
      if (evento.botao == 1) {
        definirBombaCirculacaoManual(!estadoBombaCirculacao);
        Serial.printf("[BOTÃO 1] Bomba de circulação %s.\n",
                      estadoBombaCirculacao ? "ligada" : "desligada");
      } else if (evento.botao == 2) {
        alarmeSilenciado = true;
        digitalWrite(PIN_LED_ALARM, LOW);
        Serial.println("[BOTÃO 2] Alarme silenciado.");
      }
    }
  }
}


// ═══════════════════════════════════════════════════════════════════════════
// TAREFA DO CORE 0 — Sensores + Controlo + LCD
// ═══════════════════════════════════════════════════════════════════════════
void tarefaControlo(void *param) {
  TickType_t ultimoTick = xTaskGetTickCount();
  unsigned long ultimaTrocaPagina = millis();

  while (true) {

    // ── PASSO 1: Ler sensores ──────────────────────────────────────────────
    float ph   = lerPH();
    float ec   = lerEC();
    float temp = lerTemperatura();

    Serial.printf("[LEITURA] pH=%.2f | EC=%.2f mS/cm | T=%.1f°C\n",
                  ph, ec, temp);

    // ── PASSO 2: Guardar valores com mutex (partilha com Core 1) ──────────
    if (xSemaphoreTake(mutexDados, pdMS_TO_TICKS(200)) == pdTRUE) {
      valorPH   = ph;
      valorEC   = ec;
      valorTemp = temp;
      xSemaphoreGive(mutexDados);
    }

    // ── PASSO 3: Lógica de controlo ────────────────────────────────────────
    if (modoAutomatico) {
      controlarPH(ph);
      controlarEC(ec);
    }
    verificarAlarmes(ph, ec, temp);

    // ── PASSO 4: Actualizar LCD ─────────────────────────────────────────────
    actualizarLCD(ph, ec, temp);

    // ── PASSO 5: Alternar automaticamente as páginas do LCD ────────────────
    for (int espera = 0; espera < CICLO_MS; espera += 20) {
      if ((unsigned long)(millis() - ultimaTrocaPagina) >= LCD_PAGINA_INTERVALO_MS) {
        paginaLCD = (paginaLCD + 1) % 3;
        ultimaTrocaPagina = millis();
        actualizarLCD(ph, ec, temp);
      }
      vTaskDelayUntil(&ultimoTick, pdMS_TO_TICKS(20));
    }
  }
}

void tarefaAgendamentoBomba(void *param) {
  TickType_t ultimoTick = xTaskGetTickCount();
  while (true) {
    actualizarBombaAgendada();
    vTaskDelayUntil(&ultimoTick, pdMS_TO_TICKS(VERIFICACAO_HORARIO_BOMBA_MS));
  }
}

void definirBombaCirculacaoManual(bool ligar) {
  portENTER_CRITICAL(&mutexBombaCirculacao);
  estadoBombaCirculacao = ligar;
  if (modoAutomatico) {
    instanteOverrideBomba = millis();
    bombaOverrideAtivo = true;
  }
  digitalWrite(PIN_RELE_BOMBA, ligar ? LOW : HIGH);
  portEXIT_CRITICAL(&mutexBombaCirculacao);
}

void cancelarOverrideBomba() {
  portENTER_CRITICAL(&mutexBombaCirculacao);
  bombaOverrideAtivo = false;
  portEXIT_CRITICAL(&mutexBombaCirculacao);
}

void actualizarBombaAgendada() {
  if (!modoAutomatico) return;

  bool overrideAindaAtivo = false;
  portENTER_CRITICAL(&mutexBombaCirculacao);
  if (bombaOverrideAtivo) {
    overrideAindaAtivo =
      (uint32_t)(millis() - instanteOverrideBomba) <
      DURACAO_OVERRIDE_BOMBA_MINUTOS * 60UL * 1000UL;
  }
  portEXIT_CRITICAL(&mutexBombaCirculacao);
  if (overrideAindaAtivo) return;

  struct tm horaActual;
  if (!getLocalTime(&horaActual, 20) || horaActual.tm_year + 1900 < 2024) {
    return;
  }

  const int minutosAgora = horaActual.tm_hour * 60 + horaActual.tm_min;
  const int duracao = constrain((int)duracaoOperacaoMinutos, 1, 1440);
  bool ligarBomba = false;
  String restantes = horariosOperacaoCSV;

  while (restantes.length() > 0) {
    const int separador = restantes.indexOf(',');
    String horario = separador < 0 ? restantes : restantes.substring(0, separador);
    restantes = separador < 0 ? "" : restantes.substring(separador + 1);
    horario.trim();
    if (horario.length() != 5 || horario.charAt(2) != ':') continue;
    if (!isDigit(horario.charAt(0)) || !isDigit(horario.charAt(1)) ||
        !isDigit(horario.charAt(3)) || !isDigit(horario.charAt(4))) continue;

    const int hora = horario.substring(0, 2).toInt();
    const int minuto = horario.substring(3, 5).toInt();
    if (hora < 0 || hora > 23 || minuto < 0 || minuto > 59) continue;
    const int inicio = hora * 60 + minuto;
    const int decorrido = (minutosAgora - inicio + 1440) % 1440;
    if (decorrido < duracao) {
      ligarBomba = true;
      break;
    }
  }

  bool overrideExpirado = false;
  bool estadoAlterado = false;
  portENTER_CRITICAL(&mutexBombaCirculacao);
  if (!modoAutomatico) {
    portEXIT_CRITICAL(&mutexBombaCirculacao);
    return;
  }
  if (bombaOverrideAtivo) {
    const uint32_t decorrido = (uint32_t)(millis() - instanteOverrideBomba);
    if (decorrido < DURACAO_OVERRIDE_BOMBA_MINUTOS * 60UL * 1000UL) {
      portEXIT_CRITICAL(&mutexBombaCirculacao);
      return;
    }
    bombaOverrideAtivo = false;
    overrideExpirado = true;
  }
  if (ligarBomba != estadoBombaCirculacao) {
    estadoBombaCirculacao = ligarBomba;
    digitalWrite(PIN_RELE_BOMBA, ligarBomba ? LOW : HIGH);
    estadoAlterado = true;
  }
  portEXIT_CRITICAL(&mutexBombaCirculacao);

  if (overrideExpirado) Serial.println("[BOMBA] Override manual expirado; modo automático retomado.");
  if (estadoAlterado)
    Serial.printf("[HORÁRIO] Modo automático: bomba %s.\n", ligarBomba ? "ligada" : "desligada");
}

bool aplicarSetpointsOperacaoCSV(String valoresCSV) {
  float valores[12];
  int indice = 0;

  while (valoresCSV.length() > 0 && indice < 12) {
    const int separador = valoresCSV.indexOf(',');
    String valor = separador < 0 ? valoresCSV : valoresCSV.substring(0, separador);
    valoresCSV = separador < 0 ? "" : valoresCSV.substring(separador + 1);
    valor.trim();
    if (valor.length() == 0) return false;
    char *fim;
    valores[indice] = strtof(valor.c_str(), &fim);
    if (fim == valor.c_str() || *fim != '\0') return false;
    if (!isfinite(valores[indice])) return false;
    indice++;
  }
  if (indice != 12 || valoresCSV.length() > 0) return false;

  const bool valoresValidos =
    valores[2] >= 0 && valores[2] < valores[0] && valores[0] < valores[1] &&
    valores[1] < valores[3] && valores[3] <= 14 &&
    valores[6] >= 0 && valores[6] < valores[4] && valores[4] < valores[5] &&
    valores[5] < valores[7] && valores[7] <= 10 &&
    valores[8] > -20 && valores[8] < valores[9] && valores[9] <= 80 &&
    valores[10] >= 1 && valores[10] <= 60 &&
    valores[11] >= 1 && valores[11] <= 60;
  if (!valoresValidos) return false;

  PH_MIN = valores[0]; PH_MAX = valores[1];
  PH_CRIT_L = valores[2]; PH_CRIT_H = valores[3];
  EC_MIN = valores[4]; EC_MAX = valores[5];
  EC_CRIT_L = valores[6]; EC_CRIT_H = valores[7];
  T_MAX = valores[8]; T_CRIT = valores[9];
  T_DOSE_PH = constrain((int)valores[10], 1, 3);
  T_DOSE_EC = constrain((int)valores[11], 1, 3);
  return true;
}


// ═══════════════════════════════════════════════════════════════════════════
// FUNÇÕES DE LEITURA DOS SENSORES
// ═══════════════════════════════════════════════════════════════════════════

// ── LEITURA DO pH ────────────────────────────────────────────────────────────
// Média de 10 leituras ADC para reduzir ruído
// Calibração: pH = m_ph * ADC + b_ph (regressão linear de 2 pontos)
float lerPH() {
  long soma = 0;
  for (int i = 0; i < 10; i++) {
    soma += analogRead(PIN_PH);
    delay(10);
  }
  float mediaADC = soma / 10.0;
  float ph = m_ph * mediaADC + b_ph;
  ph = constrain(ph, 0.0, 14.0);  // Garantir gama válida de pH

  return ph;
}

// ── LEITURA DA EC ─────────────────────────────────────────────────────────────
// Com compensação automática de temperatura via DS18B20
// Compensação: EC_comp = EC_bruto / (1 + 0.02 * (T - 25))
float lerEC() {
  long soma = 0;
  for (int i = 0; i < 10; i++) {
    soma += analogRead(PIN_EC);
    delay(10);
  }
  float mediaADC = soma / 10.0;
  float ec_bruto = m_ec * mediaADC;

  // Compensação de temperatura (coeficiente: 2% por °C)
  float temp_actual = valorTemp > 0 ? valorTemp : 25.0;
  float ec_comp = ec_bruto / (1.0 + 0.02 * (temp_actual - 25.0));
  ec_comp = constrain(ec_comp, 0.0, 20.0);

  return ec_comp;
}

// ── LEITURA DA TEMPERATURA DS18B20 ────────────────────────────────────────────
float lerTemperatura() {
  static bool sensorComFalha = false;
  ds18b20.requestTemperatures();
  float temp = ds18b20.getTempCByIndex(0);
  if (temp == DEVICE_DISCONNECTED_C) {
    if (!sensorComFalha) Serial.println("[ERRO] Sensor de temperatura sem ligação.");
    sensorComFalha = true;
    return -999.0;  // Valor de erro reconhecível
  }
  if (sensorComFalha) Serial.println("[TEMP] Sensor voltou a responder.");
  sensorComFalha = false;
  return temp;
}


// ═══════════════════════════════════════════════════════════════════════════
// FUNÇÕES DE CONTROLO AUTOMÁTICO
// ═══════════════════════════════════════════════════════════════════════════

// ── CONTROLO DO pH (ON/OFF com histerese) ────────────────────────────────────
// Nunca activa pH Down e pH Up simultaneamente
void controlarPH(float ph) {
  if (ph > PH_MAX) {
    // pH alto → activar bomba pH Down
    Serial.printf("[Controlo] pH=%.2f > %.1f → pH Down %ds\n",
                  ph, PH_MAX, T_DOSE_PH);
    dosagemEmCurso = true;
    digitalWrite(PIN_RELE_PH_DN, LOW);    // Ligar bomba
     estadoPHDown = true;
    vTaskDelay(pdMS_TO_TICKS(T_DOSE_PH * 1000));
    digitalWrite(PIN_RELE_PH_DN, HIGH);   // Desligar bomba
     estadoPHDown = false;
     dosagemEmCurso = false;
    // Aguardar 60s para a solução homogeneizar antes de nova leitura
    // (este delay não bloqueia o Core 1 — apenas esta tarefa)
    vTaskDelay(pdMS_TO_TICKS(5000));  // 5s de estabilização parcial

  } else if (ph < PH_MIN) {
    // pH baixo → activar bomba pH Up
    Serial.printf("[Controlo] pH=%.2f < %.1f → pH Up %ds\n",
                  ph, PH_MIN, T_DOSE_PH);
    dosagemEmCurso = true;
    digitalWrite(PIN_RELE_PH_UP, LOW);
     estadoPHUp = true;
    vTaskDelay(pdMS_TO_TICKS(T_DOSE_PH * 1000));
    digitalWrite(PIN_RELE_PH_UP, HIGH);
     estadoPHUp = false;
     dosagemEmCurso = false;
    vTaskDelay(pdMS_TO_TICKS(5000));

  }
}

// ── CONTROLO DA EC (ON/OFF) ───────────────────────────────────────────────────
// Activa Parte A e Parte B simultaneamente (nunca separadas)
void controlarEC(float ec) {
  if (ec < EC_MIN) {
    Serial.printf("[Controlo] EC=%.2f < %.1f → Nutrientes A+B %ds\n",
                  ec, EC_MIN, T_DOSE_EC);
    dosagemEmCurso = true;
    digitalWrite(PIN_RELE_EC_A, LOW);   // Parte A ON
     estadoECA = true; estadoECB = true;
    digitalWrite(PIN_RELE_EC_B, LOW);   // Parte B ON
    vTaskDelay(pdMS_TO_TICKS(T_DOSE_EC * 1000));
    digitalWrite(PIN_RELE_EC_A, HIGH);  // Parte A OFF
     estadoECA = false;
     dosagemEmCurso = false; estadoECB = false;
    digitalWrite(PIN_RELE_EC_B, HIGH);  // Parte B OFF
    vTaskDelay(pdMS_TO_TICKS(5000));

  } else if (ec > EC_MAX) {
    Serial.printf("[Controlo] EC=%.2f > %.1f → ALERTA (diluição manual)\n",
                  ec, EC_MAX);
  }
}

// ── VERIFICAÇÃO DE ALARMES CRÍTICOS ──────────────────────────────────────────
void verificarAlarmes(float ph, float ec, float temp) {
  static bool alarmeAnterior = false;
  static uint8_t leiturasCriticasConsecutivas = 0;
  static uint8_t leiturasSemAlarmeConsecutivas = 0;
  const uint8_t leiturasParaConfirmar = 2;
  bool phValido = ph >= 0.0 && ph <= 14.0;
  bool ecValida = ec >= 0.0 && ec <= 20.0;
  bool tempValida = temp >= -50.0 && temp <= 100.0;
  bool candidatoCritico = (phValido && (ph < PH_CRIT_L || ph > PH_CRIT_H)) ||
                          (ecValida && (ec < EC_CRIT_L || ec > EC_CRIT_H)) ||
                          (tempValida && temp > T_CRIT);

  if (candidatoCritico) {
    if (leiturasCriticasConsecutivas < leiturasParaConfirmar)
      leiturasCriticasConsecutivas++;
    leiturasSemAlarmeConsecutivas = 0;
  } else {
    if (leiturasSemAlarmeConsecutivas < leiturasParaConfirmar)
      leiturasSemAlarmeConsecutivas++;
    leiturasCriticasConsecutivas = 0;
  }

  bool criticoConfirmado = alarmeActivo
    ? leiturasSemAlarmeConsecutivas < leiturasParaConfirmar
    : leiturasCriticasConsecutivas >= leiturasParaConfirmar;
  alarmeActivo = criticoConfirmado;
  if (!criticoConfirmado) alarmeSilenciado = false;
  digitalWrite(PIN_LED_ALARM, (criticoConfirmado && !alarmeSilenciado) ? HIGH : LOW);

  if (criticoConfirmado && !alarmeAnterior) {
    Serial.println("[ALARME] Limite crítico ultrapassado:");
    if (ph < PH_CRIT_L || ph > PH_CRIT_H)
      Serial.printf("         pH=%.2f fora do limite crítico [%.1f–%.1f]\n",
                    ph, PH_CRIT_L, PH_CRIT_H);
    if (ec < EC_CRIT_L || ec > EC_CRIT_H)
      Serial.printf("         EC=%.2f fora do limite crítico [%.1f–%.1f]\n",
                    ec, EC_CRIT_L, EC_CRIT_H);
    if (temp > T_CRIT)
      Serial.printf("         Temp=%.1f°C acima do crítico (%.1f°C)\n",
                    temp, T_CRIT);
  } else if (!criticoConfirmado && alarmeAnterior) {
    Serial.println("[ALARME] Resolvido.");
  }
  alarmeAnterior = criticoConfirmado;
}


// ═══════════════════════════════════════════════════════════════════════════
// LCD 16×2 — ACTUALIZAÇÃO DA INTERFACE LOCAL
// ═══════════════════════════════════════════════════════════════════════════

// Mensagem simples (usada na inicialização)
void lcdMensagem(const char* linha1, const char* linha2) {
  lcd.clear();
  lcd.setCursor(0, 0); lcd.print(linha1);
  lcd.setCursor(0, 1); lcd.print(linha2);
}

void lcdMensagem(const char* linha1, String linha2) {
  lcd.clear();
  lcd.setCursor(0, 0); lcd.print(linha1);
  lcd.setCursor(0, 1); lcd.print(linha2);
}

// Actualização das 3 páginas navegáveis
void actualizarLCD(float ph, float ec, float temp) {
  lcd.clear();

  switch (paginaLCD) {

    case 0:
      // ── Página 1: pH e EC ──────────────────────────────────────────────
      // Linha 1: "pH: 5.82 [OK]  "
      // Linha 2: "EC: 1.43 [OK]  "
      lcd.setCursor(0, 0);
      lcd.print("pH:");
      lcd.print(ph, 2);
      lcd.print(" ");
      if      (ph < PH_CRIT_L || ph > PH_CRIT_H) lcd.print("[CRIT]");
      else if (ph < PH_MIN    || ph > PH_MAX)     lcd.print("[ATN!]");
      else                                          lcd.print("[OK]  ");

      lcd.setCursor(0, 1);
      lcd.print("EC:");
      lcd.print(ec, 2);
      lcd.print("ms ");
      if      (ec < EC_CRIT_L || ec > EC_CRIT_H) lcd.print("[CRIT]");
      else if (ec < EC_MIN    || ec > EC_MAX)     lcd.print("[ATN!]");
      else                                          lcd.print("[OK]  ");
      break;

    case 1:
      // ── Página 2: Temperatura e estado de comunicação ─────────────────
      // Linha 1: "Temp: 22.3C [OK]"
      // Linha 2: "WiFi:OK  FB:OK  "
      lcd.setCursor(0, 0);
      if (temp == -999.0) {
        lcd.print("Temp: SENSOR ERR");
      } else {
        lcd.print("T:");
        lcd.print(temp, 1);
        lcd.print("C ");
        if      (temp > T_CRIT) lcd.print("[CRIT]");
        else if (temp > T_MAX)  lcd.print("[ATN!]");
        else                     lcd.print("[OK]  ");
      }

      lcd.setCursor(0, 1);
      lcd.print("WiFi:");
      lcd.print(wifiOK ? "OK" : "NO");
      lcd.print(" FB:");
      lcd.print(firebaseOK ? "OK" : "NO");
      lcd.print(alarmeActivo ? " !ALRM" : "      ");
      break;

    case 2:
      // ── Página 3: Alarmes e actuadores ────────────────────────────────
      // Linha 1: "!! ALARME !!"  ou "Sistema Normal"
      // Linha 2: Detalhe do alarme ou estado das bombas
      if (alarmeActivo) {
        lcd.setCursor(0, 0);
        lcd.print("!! ALARME !!    ");
        lcd.setCursor(0, 1);
        if      (ph < PH_CRIT_L) { lcd.print("pH BAIXO:"); lcd.print(ph,2); }
        else if (ph > PH_CRIT_H) { lcd.print("pH ALTO: "); lcd.print(ph,2); }
        else if (ec < EC_CRIT_L) { lcd.print("EC BAIXA:"); lcd.print(ec,2); }
        else if (ec > EC_CRIT_H) { lcd.print("EC ALTA: "); lcd.print(ec,2); }
        else if (temp > T_CRIT)  { lcd.print("T CRIT:  "); lcd.print(temp,1); lcd.print("C"); }
      } else {
        lcd.setCursor(0, 0);
        lcd.print("Sistema OK      ");
        lcd.setCursor(0, 1);
        // Mostrar actuação actual
        bool phDown = (ph > PH_MAX);
        bool phUp   = (ph < PH_MIN);
        bool ecDos  = (ec < EC_MIN);
        if (phDown)     lcd.print("pH Down a dosar ");
        else if (phUp)  lcd.print("pH Up a dosar   ");
        else if (ecDos) lcd.print("EC A+B a dosar  ");
        else            lcd.print("Sem actuacao    ");
      }
      break;
  }
}


// ═══════════════════════════════════════════════════════════════════════════
// TAREFA DO CORE 1 — Firebase + GSM
// ═══════════════════════════════════════════════════════════════════════════
void tarefaComunicacao(void *param) {
  TickType_t ultimoTick = xTaskGetTickCount();
  bool estadoWifiAnterior = wifiOK;
  bool estadoFirebaseAnterior = firebaseOK;
  unsigned long ultimaDiagnosticoGSM = 0;

  while (true) {

    // ── Ler valores actuais com mutex ──────────────────────────────────────
    float ph, ec, temp;
    bool  alrm;
    if (xSemaphoreTake(mutexDados, pdMS_TO_TICKS(200)) == pdTRUE) {
      ph   = valorPH;
      ec   = valorEC;
      temp = valorTemp;
      alrm = alarmeActivo;
      xSemaphoreGive(mutexDados);
    } else {
      // Sem dados disponíveis — aguardar próximo ciclo
      vTaskDelayUntil(&ultimoTick, pdMS_TO_TICKS(CICLO_MS));
      continue;
    }

    // ── Verificar e reconectar Wi-Fi ───────────────────────────────────────
    wifiOK = (WiFi.status() == WL_CONNECTED);
    if (wifiOK != estadoWifiAnterior) {
      Serial.println(wifiOK ? "[WiFi] Ligado." : "[WiFi] Ligação perdida; a tentar reconectar.");
      estadoWifiAnterior = wifiOK;
    }
    if (wifiOK && !ntpConfigurado) {
      configTime(7200, 0, "pool.ntp.org", "time.google.com");
      ntpConfigurado = true;
    }
    if (!wifiOK) {
      WiFi.reconnect();
      vTaskDelay(pdMS_TO_TICKS(3000));
      wifiOK = (WiFi.status() == WL_CONNECTED);
      if (wifiOK != estadoWifiAnterior) {
        Serial.println("[WiFi] Ligado novamente.");
        estadoWifiAnterior = wifiOK;
      }
    }

    // ── Comunicação Firebase ───────────────────────────────────────────────
    if (wifiOK) {
      firebaseOK = Firebase.ready();
      if (firebaseOK != estadoFirebaseAnterior) {
        Serial.println(firebaseOK ? "[Firebase] Ligado." : "[Firebase] Ligação indisponível.");
        estadoFirebaseAnterior = firebaseOK;
      }
      if (firebaseOK) {
        enviarFirebase(ph, ec, temp, alrm);
        lerSetpointsFirebase();
        lerConfiguracaoOperacaoFirebase();
      }
    }

    if (millis() - ultimaDiagnosticoGSM >= 60000) {
      diagnosticarGSM();
      ultimaDiagnosticoGSM = millis();
    }

    // Temperatura crítica também gera SMS mesmo com Wi-Fi disponível.
    if (temp > T_CRIT) {
      enviarSMS(ph, ec, temp);
      vTaskDelay(pdMS_TO_TICKS(60000));  // Não enviar SMS repetidos (aguardar 60s)
    } else if (alrm && !wifiOK) {
      enviarSMS(ph, ec, temp);
    }

    // ── Aguardar próximo ciclo ─────────────────────────────────────────────
    vTaskDelayUntil(&ultimoTick, pdMS_TO_TICKS(CICLO_MS));
  }
}


// ═══════════════════════════════════════════════════════════════════════════
// MQTT — CONTROLO REMOTO EM TEMPO REAL
// NOTA: setInsecure() cifra a ligação TLS, mas não valida o certificado do broker.
// Para produção, substituir por mqttTLS.setCACert(CERTIFICADO_CA_DO_BROKER).
// ═══════════════════════════════════════════════════════════════════════════
void tarefaMQTT(void *param) {
  mqttTLS.setInsecure(); // Protótipo: usar certificado CA validado em instalação final.
  mqttClient.setServer(MQTT_HOST, MQTT_PORT);
  mqttClient.setCallback(mqttCallback);
  mqttClient.setBufferSize(512);
  while (true) {
    if (WiFi.status() == WL_CONNECTED) {
      if (!mqttClient.connected()) conectarMQTT();
      if (mqttClient.connected()) {
        mqttClient.loop();
        if (millis() - ultimoEstadoMQTTPublicado >= 5000) {
          publicarEstadoMQTT();
          ultimoEstadoMQTTPublicado = millis();
        }
      }
    }
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

void conectarMQTT() {
  if (millis() - ultimoMQTTReconnect < 3000) return;
  ultimoMQTTReconnect = millis();
  String clientId = String("NFT-") + SISTEMA_ID + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  static int ultimoEstadoFalha = 0;
  bool ligado = mqttClient.connect(clientId.c_str(), MQTT_USER, MQTT_PASSWORD,
                                   MQTT_BASE "/estado/ligacao", 1, true, "offline");
  if (ligado) {
    mqttOK = true;
    ultimoEstadoFalha = 0;
    mqttClient.publish(MQTT_BASE "/estado/ligacao", "online", true);
    mqttClient.subscribe(MQTT_BASE "/comando/#", 1);
    Serial.println("[MQTT] Ligado.");
    lcdMensagem("MQTT conectado", "Controlo remoto");
    publicarEstadoMQTT();
    publicarRespostaMQTT("ESP32 ligado ao broker MQTT");
  } else {
    mqttOK = false;
    const int estadoFalha = mqttClient.state();
    if (estadoFalha != ultimoEstadoFalha) {
      Serial.printf("[MQTT] Ligação falhou (código %d).\n", estadoFalha);
      ultimoEstadoFalha = estadoFalha;
    }
  }
}

void mqttCallback(char* topic, byte* payload, unsigned int length) {
  String t(topic), p;
  for (unsigned int i=0; i<length; i++) p += (char)payload[i];
  p.trim();
  executarComandoMQTT(t, p);
}

void publicarRespostaMQTT(const String &mensagem) {
  if (!mqttClient.connected()) return;
  mqttClient.publish(MQTT_BASE "/resposta/comandos", mensagem.c_str(), false);
}

void publicarEstadoMQTT() {
  if (!mqttClient.connected()) return;
  char estado[400];
  snprintf(estado, sizeof(estado),
    "{\"bomba_circulacao\":%s,\"ph_down\":%s,\"ph_up\":%s,\"ec_a\":%s,\"ec_b\":%s,\"alarme\":%s,\"alarme_silenciado\":%s,\"modo_automatico\":%s,\"estacao\":\"%s\",\"online\":true}",
    estadoBombaCirculacao?"true":"false", estadoPHDown?"true":"false",
    estadoPHUp?"true":"false", estadoECA?"true":"false", estadoECB?"true":"false",
    alarmeActivo?"true":"false", alarmeSilenciado?"true":"false",
    modoAutomatico?"true":"false", estacaoOperacao.c_str());
  mqttClient.publish(MQTT_BASE "/estado/actuadores", estado, true);
  char estadoEstacao[96];
  snprintf(estadoEstacao, sizeof(estadoEstacao),
    "{\"estacao\":\"%s\",\"modo_automatico\":%s}",
    estacaoOperacao.c_str(), modoAutomatico?"true":"false");
  mqttClient.publish(MQTT_BASE "/estado/operacao", estadoEstacao, true);
  char sensores[180];
  snprintf(sensores, sizeof(sensores), "{\"ph\":%.2f,\"ec\":%.2f,\"temperatura\":%.2f,\"alarme\":%s}",
    valorPH, valorEC, valorTemp, alarmeActivo?"true":"false");
  mqttClient.publish(MQTT_BASE "/estado/sensores", sensores, true);
}

void executarComandoMQTT(String topico, String payload) {
  String raiz = String(MQTT_BASE) + "/comando/";
  if (!topico.startsWith(raiz)) return;
  String comando = topico.substring(raiz.length());
  payload.trim();

  if (comando == "config_operacao") {
    const int primeiro = payload.indexOf(';');
    const int segundo = payload.indexOf(';', primeiro + 1);
    const int terceiro = payload.indexOf(';', segundo + 1);
    if (primeiro < 0 || segundo < 0 || terceiro < 0) {
      publicarRespostaMQTT("config_operacao:FORMATO_INVALIDO");
      return;
    }

    String modo = payload.substring(0, primeiro);
    modo.trim();
    modo.toUpperCase();
    if (modo != "AUTO" && modo != "MANUAL") {
      publicarRespostaMQTT("config_operacao:MODO_INVALIDO");
      return;
    }
    const int duracao = payload.substring(segundo + 1, terceiro).toInt();
    if (duracao < 1 || duracao > 1440) {
      publicarRespostaMQTT("config_operacao:DURACAO_INVALIDA");
      return;
    }

    String programa = payload.substring(terceiro + 1);
    const int separadorSetpoints = programa.indexOf(';');
    String setpointsCSV = separadorSetpoints < 0 ? "" : programa.substring(separadorSetpoints + 1);
    String horariosCSV = separadorSetpoints < 0 ? programa : programa.substring(0, separadorSetpoints);
    horariosCSV.trim();
    if (horariosCSV.length() == 0) {
      publicarRespostaMQTT("config_operacao:HORARIOS_INVALIDOS");
      return;
    }
    if (setpointsCSV.length() > 0 && !aplicarSetpointsOperacaoCSV(setpointsCSV)) {
      publicarRespostaMQTT("config_operacao:SETPOINTS_INVALIDOS");
      return;
    }

    modoAutomatico = modo == "AUTO";
    if (modoAutomatico) cancelarOverrideBomba();
    estacaoOperacao = payload.substring(primeiro + 1, segundo);
    duracaoOperacaoMinutos = duracao;
    horariosOperacaoCSV = horariosCSV;
    publicarRespostaMQTT("config_operacao:OK");
    Serial.printf("[OPERACAO] Modo=%s | Estação=%s | Duração=%d min | Horários=%s\n",
      modoAutomatico ? "AUTO" : "MANUAL", estacaoOperacao.c_str(),
      (int)duracaoOperacaoMinutos, horariosOperacaoCSV.c_str());
    publicarEstadoMQTT();
    return;
  }

  payload.toUpperCase();

  if (comando == "bomba_circulacao") {
    payload.toUpperCase();
    bool ligar = (payload == "ON" || payload == "LIGAR" || payload == "TRUE" || payload == "1");
    definirBombaCirculacaoManual(ligar);
    Serial.printf("[BOMBA] Circulação %s — saída do relé %s.\n", ligar?"LIGAR":"DESLIGAR", ligar?"LOW/ACTIVA":"HIGH/DESACTIVADA");
    lcdMensagem("Bomba circulacao", ligar ? "LIGADA (MQTT)" : "DESLIGADA");
    publicarEstadoMQTT();
    publicarRespostaMQTT(String("bomba_circulacao:") + (ligar?"ON":"OFF"));
  } else if (comando == "silenciar_alarme") {
    alarmeSilenciado = (payload != "UNSILENCE" && payload != "REATIVAR" && payload != "OFF" && payload != "FALSE" && payload != "0");
    digitalWrite(PIN_LED_ALARM, (alarmeActivo && !alarmeSilenciado) ? HIGH : LOW);
    Serial.printf("[ALARME] Som/indicador %s; a monitorização continua activa.\n", alarmeSilenciado?"silenciado":"reactivado");
    lcdMensagem("Alarme", alarmeSilenciado ? "Silenciado" : "Reactivado");
    publicarEstadoMQTT();
    publicarRespostaMQTT(alarmeSilenciado?"alarme:silenciado":"alarme:reactivado");
  } else if (comando == "dosagem_ph") {
    payload.toUpperCase();
    float ph = valorPH;
    if (dosagemEmCurso || !isfinite(ph) || ph <= PH_CRIT_L || ph >= PH_CRIT_H) {
      Serial.println("[SEGURANCA] Dosagem pH bloqueada: dosagem em curso ou leitura inválida/crítica.");
      publicarRespostaMQTT("dosagem_ph:RECUSADA_SEGURANCA"); return;
    }
    int dur = constrain(T_DOSE_PH, 1, 3);
    dosagemEmCurso = true;
    if (ph > PH_MAX) { digitalWrite(PIN_RELE_PH_DN, LOW); estadoPHDown=true; }
    else if (ph < PH_MIN) { digitalWrite(PIN_RELE_PH_UP, LOW); estadoPHUp=true; }
    else { dosagemEmCurso=false; Serial.println("[DOSAGEM pH] Recusada: pH já está na faixa configurada."); publicarRespostaMQTT("dosagem_ph:NAO_NECESSARIA"); return; }
    Serial.printf("[DOSAGEM pH] Bomba activada por %d s (pulso limitado).\n", dur);
    publicarEstadoMQTT();
    vTaskDelay(pdMS_TO_TICKS(dur*1000));
    digitalWrite(PIN_RELE_PH_DN, HIGH); digitalWrite(PIN_RELE_PH_UP, HIGH);
    estadoPHDown=false; estadoPHUp=false; dosagemEmCurso=false;
    Serial.println("[DOSAGEM pH] Pulso terminado; bombas desligadas.");
    publicarEstadoMQTT(); publicarRespostaMQTT("dosagem_ph:CONCLUIDA");
  } else if (comando == "dosagem_ec") {
    payload.toUpperCase();
    float ec = valorEC, temp = valorTemp;
    if (dosagemEmCurso || !isfinite(ec) || ec <= EC_CRIT_L || ec >= EC_CRIT_H || temp >= T_CRIT || ec >= EC_MIN) {
      Serial.println("[SEGURANCA] Dosagem EC bloqueada: leitura inválida/crítica ou EC não está baixa.");
      publicarRespostaMQTT("dosagem_ec:RECUSADA_SEGURANCA"); return;
    }
    int dur = constrain(T_DOSE_EC, 1, 3); dosagemEmCurso=true;
    digitalWrite(PIN_RELE_EC_A, LOW); digitalWrite(PIN_RELE_EC_B, LOW); estadoECA=true; estadoECB=true;
    Serial.printf("[DOSAGEM EC] Bombas A+B activadas por %d s.\n", dur);
    publicarEstadoMQTT();
    vTaskDelay(pdMS_TO_TICKS(dur*1000));
    digitalWrite(PIN_RELE_EC_A, HIGH); digitalWrite(PIN_RELE_EC_B, HIGH); estadoECA=false; estadoECB=false; dosagemEmCurso=false;
    Serial.println("[DOSAGEM EC] Pulso terminado; bombas desligadas.");
    publicarEstadoMQTT(); publicarRespostaMQTT("dosagem_ec:CONCLUIDA");
  } else if (comando == "gsm_teste") {
    String numero = payload;
    if (!numero.startsWith("+") || numero.length()<9 || numero.length()>16) {
      Serial.println("[GSM] Número inválido recebido via MQTT."); publicarRespostaMQTT("gsm_teste:NUMERO_INVALIDO"); return;
    }
    String id = String(millis()); mqttUltimoRequestSMS = id;
    Serial.printf("[GSM] Pedido de teste recebido via MQTT para %s.\n", numero.c_str());
    publicarRespostaMQTT("gsm_teste:EM_PROCESSAMENTO");
    enviarSMSTeste(numero, id);
  } else if (comando == "modo") {
    modoAutomatico = payload != "MANUAL";
    if (modoAutomatico) cancelarOverrideBomba();
    Serial.printf("[MODO] Modo de operação: %s\n", modoAutomatico ? "AUTOMATICO" : "MANUAL");
    publicarRespostaMQTT(String("modo:") + (modoAutomatico ? "AUTO" : "MANUAL"));
  } else {
    Serial.printf("[MQTT] Comando desconhecido: %s\n", comando.c_str());
    publicarRespostaMQTT(String("ERRO:comando_desconhecido:")+comando);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// FUNÇÕES DE COMUNICAÇÃO FIREBASE
// ═══════════════════════════════════════════════════════════════════════════

// ── ENVIAR LEITURAS AO FIREBASE ───────────────────────────────────────────────
void enviarFirebase(float ph, float ec, float temp, bool alarme) {
  // O cliente MQTT é usado apenas pela tarefa MQTT; os dados de sensores são publicados por ela.
  // 1. Actualizar nó /actual (valores mais recentes — lidos pelo dashboard)
  FirebaseJson jsonActual;
  jsonActual.set("ph",           ph);
  jsonActual.set("ec",           ec);
  jsonActual.set("temperatura",  temp);
  jsonActual.set("alarme",       alarme);
  jsonActual.set("timestamp",    (int)(millis()/1000));

  if (!Firebase.RTDB.setJSON(&fbData, FB_PATH"/actual", &jsonActual)) {
    Serial.println("[Firebase] Erro /actual: " + fbData.errorReason());
  }

  // 2. Adicionar ao histórico /leituras (push ID único gerado pelo Firebase)
  FirebaseJson jsonLeitura;
  jsonLeitura.set("ph",          ph);
  jsonLeitura.set("ec",          ec);
  jsonLeitura.set("temperatura", temp);
  jsonLeitura.set("alarme",      alarme);
  jsonLeitura.set("sistema",     SISTEMA_ID);
  // Timestamp do servidor Firebase (mais fiável que millis())
  jsonLeitura.set("timestamp/.sv", "timestamp");  // ServerValue.TIMESTAMP

  if (!Firebase.RTDB.pushJSON(&fbData, FB_PATH"/leituras", &jsonLeitura)) {
    Serial.println("[Firebase] Erro histórico: " + fbData.errorReason());
  }

  // 3. Registar apenas a transição para alarme, evitando duplicar alertas a cada ciclo
  if (alarme && !ultimoEstadoAlarmePublicado) {
    FirebaseJson jsonAlerta;
    jsonAlerta.set("ph", ph);
    jsonAlerta.set("ec", ec);
    jsonAlerta.set("temperatura", temp);
    jsonAlerta.set("resolvido", false);
    jsonAlerta.set("sistema", SISTEMA_ID);
    jsonAlerta.set("timestamp/.sv", "timestamp");
    if (!Firebase.RTDB.pushJSON(&fbData, FB_PATH"/alertas", &jsonAlerta))
      Serial.println("[Firebase] Erro ao registar alerta: " + fbData.errorReason());
  }
  if (!alarme && ultimoEstadoAlarmePublicado) {
    Firebase.RTDB.setBool(&fbData, FB_PATH"/estadoAlarme/resolvido", true);
  }
  ultimoEstadoAlarmePublicado = alarme;
}

// ── LER SETPOINTS DO FIREBASE (actualizados pelo operador no dashboard) ───────
void lerSetpointsFirebase() {
  if (!Firebase.ready() || mqttOK) return;
  if (!Firebase.RTDB.getJSON(&fbData, FB_PATH"/setpoints")) return;

  FirebaseJson setpoints = fbData.jsonObject();
  FirebaseJsonData valor;
  const auto lerFloat = [&setpoints](const char *chave, float &destino) {
    FirebaseJsonData dado;
    if (setpoints.get(dado, chave) && dado.success) destino = dado.floatValue;
  };
  lerFloat("ph_min", PH_MIN);
  lerFloat("ph_max", PH_MAX);
  lerFloat("ph_crit_l", PH_CRIT_L);
  lerFloat("ph_crit_h", PH_CRIT_H);
  lerFloat("ec_min", EC_MIN);
  lerFloat("ec_max", EC_MAX);
  lerFloat("ec_crit_l", EC_CRIT_L);
  lerFloat("ec_crit_h", EC_CRIT_H);
  lerFloat("t_max", T_MAX);
  lerFloat("t_crit", T_CRIT);
  if (setpoints.get(valor, "t_dose_ph") && valor.success) T_DOSE_PH = valor.intValue;
  if (setpoints.get(valor, "t_dose_ec") && valor.success) T_DOSE_EC = valor.intValue;

}

void lerConfiguracaoOperacaoFirebase() {
  if (!Firebase.ready() || mqttOK) return;
  if (!Firebase.RTDB.getJSON(&fbData, FB_PATH"/configuracao/operacao")) return;

  FirebaseJson operacao = fbData.jsonObject();
  FirebaseJsonData valor;
  if (operacao.get(valor, "modo") && valor.success) {
    String modo = valor.stringValue;
    modo.trim();
    modo.toUpperCase();
    if (modo == "AUTO" || modo == "AUTOMÁTICO" || modo == "AUTOMATICO") {
      modoAutomatico = true;
      cancelarOverrideBomba();
    } else if (modo == "MANUAL") modoAutomatico = false;
  }
  if (operacao.get(valor, "estacao") && valor.success)
    estacaoOperacao = valor.stringValue;
  if (operacao.get(valor, "horarios") && valor.success) {
    String horarios = valor.stringValue;
    if (horarios.length() > 0) horariosOperacaoCSV = horarios;
  }
  if (operacao.get(valor, "duracao") && valor.success) {
    const int duracao = valor.intValue;
    if (duracao >= 1 && duracao <= 1440) duracaoOperacaoMinutos = duracao;
  }
}


// ═══════════════════════════════════════════════════════════════════════════
// COMANDOS REMOTOS E ESTADO DOS ACTUADORES
// Caminhos compatíveis com o dashboard: /sistema/comandos e /sistema/actuadores
// ═══════════════════════════════════════════════════════════════════════════
void publicarEstadoActuadores() {
  if (!Firebase.ready() || WiFi.status() != WL_CONNECTED) return;
  FirebaseJson j;
  j.set("bomba_circulacao", estadoBombaCirculacao);
  j.set("ph_down", estadoPHDown);
  j.set("ph_up", estadoPHUp);
  j.set("ec_a", estadoECA);
  j.set("ec_b", estadoECB);
  j.set("alarme", alarmeActivo);
  j.set("alarme_silenciado", alarmeSilenciado);
  j.set("modo_automatico", modoAutomatico);
  j.set("estacao", estacaoOperacao);
  j.set("online", true);
  j.set("timestamp/.sv", "timestamp");
  if (!Firebase.RTDB.setJSON(&fbData, FB_PATH"/actuadores", &j))
    Serial.println("[Firebase] Falha ao publicar actuadores: " + fbData.errorReason());
}

void processarComandosFirebase(float ph, float ec, float temp) {
  if (!Firebase.ready()) return;
  bool cmd = false;

  // Circulação: comando persistente ON/OFF
  if (Firebase.RTDB.getBool(&fbData, FB_PATH"/comandos/bomba_circulacao")) {
    cmd = fbData.boolData();
    if (cmd != estadoBombaCirculacao) {
      definirBombaCirculacaoManual(cmd);
      Serial.printf("[COMANDO] Bomba de circulação: %s.\n", cmd ? "LIGADA" : "DESLIGADA");
      Firebase.RTDB.setString(&fbData, FB_PATH"/comandos/estado_bomba", cmd ? "ligada" : "desligada");
    }
  }

  // Silenciar apenas o indicador local; o estado crítico continua registado.
  if (Firebase.RTDB.getBool(&fbData, FB_PATH"/comandos/silenciar_alarme") && fbData.boolData()) {
    alarmeSilenciado = true;
    digitalWrite(PIN_LED_ALARM, LOW);
    Firebase.RTDB.setBool(&fbData, FB_PATH"/comandos/silenciar_alarme", false);
    Firebase.RTDB.setString(&fbData, FB_PATH"/comandos/estado_alarme", "silenciado");
    Serial.println("[COMANDO] Alarme silenciado no ESP32; monitorização continua activa.");
  }

  // Dosagens remotas são pulsos limitados e só são aceites com leituras não críticas.
  if (Firebase.RTDB.getBool(&fbData, FB_PATH"/comandos/dosagem_ph") && fbData.boolData()) {
    Firebase.RTDB.setBool(&fbData, FB_PATH"/comandos/dosagem_ph", false);
    if (!dosagemEmCurso && ph > PH_CRIT_L && ph < PH_CRIT_H && temp > -50 && temp < T_CRIT) {
      if (ph > PH_MAX) {
        int dur = constrain(T_DOSE_PH, 1, 3);
        Serial.printf("[COMANDO] Pulso remoto pH Down durante %d s.\n", dur);
        dosagemEmCurso = true;
        digitalWrite(PIN_RELE_PH_DN, LOW); estadoPHDown = true; publicarEstadoActuadores();
        vTaskDelay(pdMS_TO_TICKS(dur * 1000));
        digitalWrite(PIN_RELE_PH_DN, HIGH); estadoPHDown = false; dosagemEmCurso = false; publicarEstadoActuadores();
      } else if (ph < PH_MIN) {
        int dur = constrain(T_DOSE_PH, 1, 3);
        Serial.printf("[COMANDO] Pulso remoto pH Up durante %d s.\n", dur);
        dosagemEmCurso = true;
        digitalWrite(PIN_RELE_PH_UP, LOW); estadoPHUp = true; publicarEstadoActuadores();
        vTaskDelay(pdMS_TO_TICKS(dur * 1000));
        digitalWrite(PIN_RELE_PH_UP, HIGH); estadoPHUp = false; dosagemEmCurso = false; publicarEstadoActuadores();
      } else Serial.println("[COMANDO] Dosagem pH ignorada: pH já está no intervalo configurado.");
    } else Serial.println("[SEGURANÇA] Dosagem pH bloqueada: leitura crítica/inválida.");
    Firebase.RTDB.setString(&fbData, FB_PATH"/comandos/estado_dosagem_ph", "processado");
  }

  if (Firebase.RTDB.getBool(&fbData, FB_PATH"/comandos/dosagem_ec") && fbData.boolData()) {
    Firebase.RTDB.setBool(&fbData, FB_PATH"/comandos/dosagem_ec", false);
    if (!dosagemEmCurso && ec > EC_CRIT_L && ec < EC_CRIT_H && temp > -50 && temp < T_CRIT && ec < EC_MIN) {
      int dur = constrain(T_DOSE_EC, 1, 3);
      Serial.printf("[COMANDO] Pulso remoto de nutrientes A+B durante %d s.\n", dur);
      dosagemEmCurso = true;
      digitalWrite(PIN_RELE_EC_A, LOW); digitalWrite(PIN_RELE_EC_B, LOW);
      estadoECA = true; estadoECB = true; publicarEstadoActuadores();
      vTaskDelay(pdMS_TO_TICKS(dur * 1000));
      digitalWrite(PIN_RELE_EC_A, HIGH); digitalWrite(PIN_RELE_EC_B, HIGH);
      estadoECA = false; estadoECB = false; dosagemEmCurso = false; publicarEstadoActuadores();
    } else Serial.println("[SEGURANÇA] Dosagem EC bloqueada: leitura não permite dosagem.");
    Firebase.RTDB.setString(&fbData, FB_PATH"/comandos/estado_dosagem_ec", "processado");
  }

  // Teste SMS: /gsm/test/request = {id, numero}; responde em /gsm/test/status
  if (Firebase.RTDB.getJSON(&fbData, FB_PATH"/gsm/test/request")) {
    FirebaseJson pedido = fbData.jsonObject();
    FirebaseJsonData vId, vNum;
    pedido.get(vId, "id"); pedido.get(vNum, "numero");
    String id = vId.success ? vId.stringValue : "";
    String numero = vNum.success ? vNum.stringValue : "";
    if (id.length() && id != ultimoPedidoSMSTeste && numero.startsWith("+") && numero.length() >= 9 && numero.length() <= 16) {
      ultimoPedidoSMSTeste = id;
      FirebaseJson st; st.set("id", id); st.set("status", "sending"); st.set("message", "Pedido recebido pelo ESP32");
      Firebase.RTDB.setJSON(&fbData, FB_PATH"/gsm/test/status", &st);
      Serial.println("[GSM] Pedido de teste SMS recebido do dashboard.");
      enviarSMSTeste(numero, id);
    }
  }
}

void enviarSMSTeste(String numero, String requestId) {
  bool enviado = false;
  String resposta = "";
  if (gsmPronto()) {
    gsmSerial.println("AT+CMGF=1"); delay(400);
    gsmSerial.println("AT+CSCS=\"GSM\""); delay(400);
    gsmSerial.println("AT+CMGS=\"" + numero + "\""); delay(700);
    gsmSerial.print("Teste do Sistema NFT. ESP32 e Firebase comunicam correctamente.");
    gsmSerial.write(0x1A); delay(5000);
    while (gsmSerial.available()) resposta += (char)gsmSerial.read();
    enviado = resposta.indexOf("+CMGS") >= 0;
  }
  String resultado = enviado ? "sent" : "error";
  String detalhe = enviado ? "SMS submetido ao módulo GSM" : (resposta.length() ? resposta : "Módulo GSM não respondeu ou não confirmou o envio");
  Serial.printf("[GSM] Teste SMS %s.\n", enviado ? "enviado" : "falhou");
  if (mqttClient.connected()) {
    String json = String("{\"id\":\"") + requestId + "\",\"status\":\"" + resultado + "\",\"message\":\"" + detalhe + "\"}";
    mqttClient.publish(MQTT_BASE "/estado/gsm", json.c_str(), true);
    publicarRespostaMQTT(String("gsm_teste:")+resultado);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// FUNÇÕES GSM — ENVIO DE SMS
// ═══════════════════════════════════════════════════════════════════════════

// ── VERIFICAR SE O MÓDULO GSM ESTÁ PRONTO ────────────────────────────────────
bool gsmPronto() {
  String resposta = executarComandoGSM("AT", 700);
  return resposta.indexOf("OK") >= 0;
}

String executarComandoGSM(const String &comando, unsigned long esperaMs) {
  while (gsmSerial.available()) gsmSerial.read();
  gsmSerial.println(comando);
  unsigned long inicio = millis();
  String resposta = "";
  while (millis() - inicio < esperaMs) {
    while (gsmSerial.available()) resposta += (char)gsmSerial.read();
    delay(10);
  }
  return resposta;
}

void diagnosticarGSM() {
  String at = executarComandoGSM("AT", 700);
  bool moduloRespondendo = at.indexOf("OK") >= 0;
  String cpin = executarComandoGSM("AT+CPIN?", 900);
  bool simPronto = cpin.indexOf("READY") >= 0;
  String csq = executarComandoGSM("AT+CSQ", 900);
  int sinalRssi = -1;
  int inicioCsq = csq.indexOf("+CSQ:");
  if (inicioCsq >= 0) {
    int virgula = csq.indexOf(',', inicioCsq);
    if (virgula > inicioCsq) {
      String rssiTexto = csq.substring(inicioCsq + 5, virgula);
      rssiTexto.trim();
      sinalRssi = rssiTexto.toInt();
    }
  }
  int sinalDbm = (sinalRssi >= 0 && sinalRssi <= 31) ? (2 * sinalRssi - 113) : -999;
  String creg = executarComandoGSM("AT+CREG?", 900);
  bool redePronta = creg.indexOf(",1") >= 0 || creg.indexOf(",5") >= 0;
  String rede = redePronta ? "registada" : "sem registo";
  String estado = !moduloRespondendo ? "Módulo sem resposta" :
                  !simPronto ? "SIM não pronta" :
                  !redePronta ? "Sem rede móvel" : "Pronto";

  Serial.printf("[GSM] %s | SIM=%s | Rede=%s | CSQ=%d\n",
    estado.c_str(), simPronto ? "OK" : "NO", rede.c_str(), sinalRssi);

  FirebaseJson status;
  status.set("estado", estado);
  status.set("moduloRespondendo", moduloRespondendo);
  status.set("simPronto", simPronto);
  status.set("rede", rede);
  status.set("sinalRssi", sinalRssi);
  status.set("sinalDbm", sinalDbm);
  status.set("detalhe", String("AT=") + (moduloRespondendo ? "OK" : "SEM RESPOSTA") +
    "; CPIN=" + (simPronto ? "READY" : "NAO_PRONTO") +
    "; CREG=" + (redePronta ? "REGISTADA" : "NAO_REGISTADA"));
  status.set("timestamp/.sv", "timestamp");

  if (firebaseOK) Firebase.RTDB.setJSON(&fbData, FB_PATH"/gsm/status", &status);
  if (mqttClient.connected()) {
    String json = "{\"estado\":\"" + estado + "\",\"moduloRespondendo\":" +
      String(moduloRespondendo ? "true" : "false") +
      ",\"simPronto\":" + String(simPronto ? "true" : "false") +
      ",\"rede\":\"" + rede + "\",\"sinalRssi\":" + String(sinalRssi) +
      ",\"sinalDbm\":" + String(sinalDbm) +
      ",\"timestamp\":" + String((uint32_t)time(nullptr)) + "}";
    mqttClient.publish(MQTT_BASE "/estado/gsm", json.c_str(), true);
  }
}

// ── ENVIAR SMS AO OPERADOR ────────────────────────────────────────────────────
void enviarSMS(float ph, float ec, float temp) {
  // Verificar se o módulo responde
  if (!gsmPronto()) {
    Serial.println("[GSM] ERRO: Módulo não responde. SMS não enviado.");
    return;
  }

  // Construir mensagem de alerta
  String msg = "ALERTA NFT NAMPULA\n";
  msg += "Sistema: " + String(SISTEMA_ID) + "\n";
  if (ph < PH_CRIT_L || ph > PH_CRIT_H)
    msg += "pH=" + String(ph, 2) + " CRITICO!\n";
  if (ec < EC_CRIT_L || ec > EC_CRIT_H)
    msg += "EC=" + String(ec, 2) + " CRITICO!\n";
  if (temp > T_CRIT)
    msg += "T=" + String(temp, 1) + "C CRITICO!\n";
  msg += "Verificar sistema urgente.";

  // Sequência de comandos AT para envio de SMS
  gsmSerial.println("AT+CMGF=1");          // Modo texto SMS
  delay(500);
  gsmSerial.println("AT+CSCS=\"GSM\"");    // Codificação de caracteres GSM
  delay(500);
  gsmSerial.println("AT+CMGS=\"" + String(GSM_NUMERO_OPERADOR) + "\"");
  delay(500);
  gsmSerial.print(msg);
  gsmSerial.write(0x1A);                   // Ctrl+Z — enviar SMS
  delay(5000);                             // Aguardar confirmação de envio

  // Ler resposta do módulo GSM
  String resposta = "";
  while (gsmSerial.available()) {
    resposta += (char)gsmSerial.read();
  }
  if (resposta.indexOf("+CMGS") >= 0) {
    Serial.println("[GSM] SMS enviado com sucesso!");
  } else {
    Serial.println("[GSM] AVISO: Confirmação de SMS não recebida.");
  }
}


// ═══════════════════════════════════════════════════════════════════════════
// FUNÇÃO AUXILIAR: CALIBRAÇÃO NO MONITOR SÉRIE
// Para usar: descomentar o bloco abaixo e fazer upload, abrir Monitor Série
// ═══════════════════════════════════════════════════════════════════════════
/*
void modoCalibracaoPH() {
  Serial.println("═══════════════════════════════════════");
  Serial.println("  MODO DE CALIBRAÇÃO pH");
  Serial.println("═══════════════════════════════════════");
  Serial.println("Passo 1: Imergir eléctrodo em tampão pH 7.0");
  Serial.println("Aguardar 60 segundos...");
  delay(60000);
  long soma7 = 0;
  for (int i=0; i<20; i++) { soma7 += analogRead(PIN_PH); delay(100); }
  float ADC_7 = soma7 / 20.0;
  Serial.printf("ADC para pH 7.0: %.0f\n", ADC_7);

  Serial.println("\nPasso 2: Lavar e imergir em tampão pH 4.0");
  Serial.println("Aguardar 60 segundos...");
  delay(60000);
  long soma4 = 0;
  for (int i=0; i<20; i++) { soma4 += analogRead(PIN_PH); delay(100); }
  float ADC_4 = soma4 / 20.0;
  Serial.printf("ADC para pH 4.0: %.0f\n", ADC_4);

  float m = (7.0 - 4.0) / (ADC_7 - ADC_4);
  float b = 7.0 - m * ADC_7;
  Serial.println("\n═══ RESULTADO DA CALIBRAÇÃO ═══");
  Serial.printf("m_ph = %.6f\n", m);
  Serial.printf("b_ph = %.4f\n", b);
  Serial.println("Actualizar estes valores no código e recompilar.");
}
*/

// ═══════════════════════════════════════════════════════════════════════════
// FIM DO FIRMWARE
// ═══════════════════════════════════════════════════════════════════════════