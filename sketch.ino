// ==================================================
// COMPLETE IoT MONITORING SYSTEM
// ESP32 + PIR sensor -> Wi-Fi -> MQTT -> web dashboard
// ==================================================

#include <WiFi.h>
#include <PubSubClient.h>
#include <esp_system.h>

// Wi-Fi name and password live in secrets.h, which is NOT uploaded to GitHub.
// Copy secrets.example.h to secrets.h and fill in your own values.
#include "secrets.h"

// ---------------- PIN CONFIGURATION ----------------
#define PIR_PIN 27
#define LED_PIN 26
#define BUTTON_PIN 25   // Hold to simulate a network outage

// ---------------- MQTT CONFIGURATION ----------------
const char* MQTT_SERVER = "broker.emqx.io";
const int MQTT_PORT = 1883;
const char* MQTT_CLIENT_ID = "godwin27-iot-monitor-esp32";

// Sensor readings, one per second
const char* TOPIC_MOTION = "upstartinterns/godwin27/iot-monitor/motion";

// Device health for the dashboard (retained)
const char* TOPIC_STATUS = "upstartinterns/godwin27/iot-monitor/status";

// The broker publishes this by itself if the ESP32 disappears (Last Will)
const char* OFFLINE_MESSAGE = "{\"device\":\"offline\"}";

WiFiClient wifiClient;
PubSubClient mqttClient(wifiClient);

// ---------------- TIMER INTERVALS (ms) ----------------
const unsigned long SENSOR_INTERVAL = 50;
const unsigned long PUBLISH_INTERVAL = 1000;
const unsigned long STATUS_INTERVAL = 5000;
const unsigned long WIFI_RETRY_INTERVAL = 10000;
const unsigned long MQTT_RETRY_INTERVAL = 4000;
const unsigned long BUFFER_SEND_INTERVAL = 300;
const unsigned long BUTTON_DEBOUNCE = 40;

// ---------------- TIMERS ----------------
unsigned long lastSensorTime = 0;
unsigned long lastPublishTime = 0;
unsigned long lastStatusTime = 0;
unsigned long lastWiFiAttempt = 0;
unsigned long lastMQTTAttempt = 0;
unsigned long lastBufferSend = 0;
unsigned long lastButtonChange = 0;

// ---------------- STATE ----------------
int motionState = LOW;
int previousButtonState = HIGH;
int stableButtonState = HIGH;
bool simulatedOffline = false;
bool previousWiFiState = false;

unsigned long motionEvents = 0;     // Times motion went from 0 to 1
unsigned long mqttConnections = 0;  // 1 = first connection, more = reconnections

// ---------------- OFFLINE BUFFER (RAM) ----------------
struct Reading {
  unsigned long sequence;
  unsigned long uptime;
  int motion;
};

const int BUFFER_SIZE = 30;
Reading offlineBuffer[BUFFER_SIZE];
int bufferHead = 0;
int bufferTail = 0;
int bufferCount = 0;
unsigned long nextSequence = 1;
unsigned long droppedReadings = 0;

// ==================================================
// WIFI
// ==================================================

void startWiFi() {
  Serial.println("Starting WiFi connection...");

  // Cancel any attempt still in progress before starting a new one
  WiFi.disconnect(false, false);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD, WIFI_CHANNEL);

  lastWiFiAttempt = millis();
}

// ==================================================
// OFFLINE BUFFER
// ==================================================

void bufferReading(const Reading &reading) {
  if (bufferCount >= BUFFER_SIZE) {
    droppedReadings++;
    Serial.printf("BUFFER FULL! Dropped readings: %lu\n", droppedReadings);
    return;
  }

  offlineBuffer[bufferTail] = reading;
  bufferTail = (bufferTail + 1) % BUFFER_SIZE;
  bufferCount++;

  Serial.printf("Buffered reading #%lu | Queue: %d\n",
                reading.sequence, bufferCount);
}

// ==================================================
// MQTT PUBLISHING
// ==================================================

bool publishReading(const Reading &reading, bool buffered) {
  char payload[160];

  snprintf(payload, sizeof(payload),
           "{\"sequence\":%lu,\"uptime_ms\":%lu,"
           "\"motion\":%d,\"buffered\":%s}",
           reading.sequence, reading.uptime, reading.motion,
           buffered ? "true" : "false");

  return mqttClient.publish(TOPIC_MOTION, payload, false);
}

// Why the ESP32 last started: useful for spotting power problems
const char* resetReason() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:  return "power_on";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_SW:       return "software";
    case ESP_RST_PANIC:    return "crash";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:      return "watchdog";
    default:               return "other";
  }
}

void publishStatus() {
  char payload[256];

  snprintf(payload, sizeof(payload),
           "{\"device\":\"online\",\"rssi\":%d,\"buffer\":%d,"
           "\"buffer_size\":%d,\"dropped\":%lu,\"motion_events\":%lu,"
           "\"mqtt_connections\":%lu,\"uptime_ms\":%lu,\"reset\":\"%s\"}",
           (int)WiFi.RSSI(), bufferCount, BUFFER_SIZE, droppedReadings,
           motionEvents, mqttConnections, millis(), resetReason());

  // Retained: a dashboard opened later sees the last status immediately
  if (!mqttClient.publish(TOPIC_STATUS, payload, true)) {
    Serial.println("Status publish failed!");
  }

  lastStatusTime = millis();
}

// Send one stored reading at a time, oldest first
void flushBuffer(unsigned long now) {
  if (!mqttClient.connected() || bufferCount == 0) return;
  if (now - lastBufferSend < BUFFER_SEND_INTERVAL) return;

  Reading reading = offlineBuffer[bufferHead];

  if (publishReading(reading, true)) {
    bufferHead = (bufferHead + 1) % BUFFER_SIZE;
    bufferCount--;
    lastBufferSend = now;

    Serial.printf("Buffered reading #%lu sent! Remaining: %d\n",
                  reading.sequence, bufferCount);

    if (bufferCount == 0) publishStatus();
  } else {
    Serial.println("Buffer sending failed. Keeping reading.");
    mqttClient.disconnect();
  }
}

// ==================================================
// MQTT CONNECTION
// ==================================================

void reconnectMQTT(unsigned long now) {
  if (simulatedOffline) return;
  if (WiFi.status() != WL_CONNECTED) return;
  if (mqttClient.connected()) return;
  if (lastMQTTAttempt != 0 && now - lastMQTTAttempt < MQTT_RETRY_INTERVAL) return;

  lastMQTTAttempt = now;
  Serial.print("Connecting to MQTT... ");

  // Last Will: topic, QoS 0, retained, message
  if (mqttClient.connect(MQTT_CLIENT_ID, TOPIC_STATUS, 0, true, OFFLINE_MESSAGE)) {
    mqttConnections++;
    Serial.println("MQTT CONNECTED!");
    publishStatus();
  } else {
    Serial.printf("MQTT failed. State: %d. Retrying...\n", mqttClient.state());
  }
}

// ==================================================
// OUTAGE BUTTON
// ==================================================

void handleButton(unsigned long now) {
  int rawButtonState = digitalRead(BUTTON_PIN);

  if (rawButtonState != previousButtonState) {
    previousButtonState = rawButtonState;
    lastButtonChange = now;
  }

  if (now - lastButtonChange < BUTTON_DEBOUNCE ||
      rawButtonState == stableButtonState) {
    return;
  }

  stableButtonState = rawButtonState;

  if (stableButtonState == LOW) {
    simulatedOffline = true;

    // Drop the connection without a polite MQTT goodbye, like a real outage.
    // The broker then publishes our Last Will ("offline") to the dashboard.
    wifiClient.stop();
    WiFi.disconnect(false, false);

    Serial.println("\nNETWORK OFFLINE!");
    Serial.println("Buffering sensor readings...");
  } else {
    simulatedOffline = false;
    lastMQTTAttempt = 0;

    Serial.println("\nNETWORK RESTORED!");
    startWiFi();
  }
}

// ==================================================
// SETUP
// ==================================================

void setup() {
  Serial.begin(115200);

  pinMode(PIR_PIN, INPUT);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUTTON_PIN, INPUT_PULLUP);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(false);  // Reconnection is handled in loop()

  mqttClient.setServer(MQTT_SERVER, MQTT_PORT);
  mqttClient.setKeepAlive(15);
  mqttClient.setSocketTimeout(3);
  mqttClient.setBufferSize(512);

  Serial.println("\n==============================");
  Serial.println("COMPLETE IoT MONITORING SYSTEM");
  Serial.println("==============================");
  Serial.printf("Reset reason: %s\n", resetReason());

  startWiFi();
}

// ==================================================
// MAIN LOOP (non-blocking)
// ==================================================

void loop() {
  unsigned long now = millis();

  // 1. Outage button
  handleButton(now);

  // 2. Wi-Fi state changes
  bool wifiConnected = (WiFi.status() == WL_CONNECTED);

  if (wifiConnected && !previousWiFiState) {
    Serial.println("WiFi CONNECTED!");
  }
  if (!wifiConnected && previousWiFiState) {
    Serial.println("WiFi connection lost!");
    wifiClient.stop();
  }
  previousWiFiState = wifiConnected;

  // 3. Automatic Wi-Fi reconnection
  if (!simulatedOffline && !wifiConnected &&
      millis() - lastWiFiAttempt >= WIFI_RETRY_INTERVAL) {
    startWiFi();
  }

  // 4. MQTT connection, stored readings and status
  reconnectMQTT(now);

  if (mqttClient.connected()) {
    mqttClient.loop();
    flushBuffer(now);

    if (millis() - lastStatusTime >= STATUS_INTERVAL) {
      publishStatus();
    }
  }

  // 5. Read the sensor every 50 ms
  if (now - lastSensorTime >= SENSOR_INTERVAL) {
    lastSensorTime = now;

    int reading = digitalRead(PIR_PIN);
    if (reading == HIGH && motionState == LOW) {
      motionEvents++;
      if (mqttClient.connected()) publishStatus();  // Update the count at once
    }

    motionState = reading;
    digitalWrite(LED_PIN, motionState);
  }

  // 6. Publish (or store) one reading every second
  if (now - lastPublishTime >= PUBLISH_INTERVAL) {
    lastPublishTime = now;

    Reading current = { nextSequence++, now, motionState };

    // If older readings are waiting, queue this one so the order is kept
    if (mqttClient.connected() && bufferCount == 0) {
      if (publishReading(current, false)) {
        Serial.printf("Published #%lu | Motion: %d\n",
                      current.sequence, current.motion);
      } else {
        Serial.println("Publish failed!");
        bufferReading(current);
        mqttClient.disconnect();
      }
    } else {
      bufferReading(current);
    }

    Serial.printf("STATUS | Motion: %s | WiFi: %s | MQTT: %s | Buffer: %d\n",
                  motionState ? "DETECTED" : "NONE",
                  WiFi.status() == WL_CONNECTED ? "ONLINE" : "OFFLINE",
                  mqttClient.connected() ? "CONNECTED" : "DISCONNECTED",
                  bufferCount);
  }
}
