# Complete IoT Monitoring System

## ESP32 Motion Monitoring with MQTT and a Live Web Dashboard

![Dashboard showing motion detected](Dashboard%20Motion%20Detected.jpg)

### 1. Project Overview

This project is a complete IoT monitoring system, from the sensor to a screen that a person can read.

An ESP32 reads a PIR motion sensor and publishes the readings to an MQTT broker through Wi-Fi. A web dashboard receives them and shows live motion, connection status and event history. If the network fails, the ESP32 stores its readings and sends them after reconnecting.

### 2. System Architecture

![System architecture](System%20Architecture.svg)

### 3. Components Used

- ESP32 DevKit V1
- PIR Motion Sensor
- Red LED
- 220Ω Resistor
- Pushbutton
- Wokwi Online Simulator

### 4. Circuit Connections

| Component | ESP32 Pin |
|---|---|
| PIR VCC (+) | 5V |
| PIR OUT (D) | GPIO 27 |
| PIR GND (-) | GND |
| LED Anode (+) | GPIO 26 through 220Ω resistor |
| LED Cathode (-) | GND |
| Pushbutton | GPIO 25 and GND |

Holding the pushbutton simulates a network outage.

![Circuit diagram](Circuit%20Diagram.png)

### 5. Technologies Used

- Embedded C++ with the PubSubClient library
- Wi-Fi and MQTT
- HTML, CSS and JavaScript
- MQTT.js over secure WebSockets

### 6. How to Run

**Device (simulation)**

1. Open the Wokwi project: https://wokwi.com/projects/484630759033546753
2. Press the green Play button.
3. Click the PIR sensor and select **Simulate motion**.
4. Ctrl+click the pushbutton to hold it and start an outage. Click it again to restore the network.

**Dashboard**

1. Download this repository.
2. Open `dashboard/index.html` in a browser. An internet connection is needed.
3. Keep the dashboard and Wokwi in separate windows, because browsers can slow down hidden tabs.

**Real ESP32**

1. Copy `secrets.example.h` to `secrets.h` and enter your Wi-Fi details.
2. Install the PubSubClient library, then upload `sketch.ino`.

### 7. MQTT Messages

| Topic | Purpose |
|---|---|
| `upstartinterns/godwin27/iot-monitor/motion` | One sensor reading per second |
| `upstartinterns/godwin27/iot-monitor/status` | Device health every 5 seconds and on each motion event |

Example reading:

```json
{
  "sequence": 17,
  "uptime_ms": 18484,
  "motion": 1,
  "buffered": false
}
```

The `buffered` field shows whether the reading was stored during an outage.

### 8. Dashboard Features

- **Radar dial:** the current state in the centre and the last 60 readings around the edge
- **Signal path:** shows which link is working between the sensor, ESP32, broker and screen
- **Key figures:** motion events, offline buffer and Wi-Fi signal
- **Event history:** motion, outages and recovered readings, with the time they happened

![Dashboard while the device is offline](Dashboard%20Offline.jpg)

### 9. Reliability

| Problem | How it is handled |
|---|---|
| Wi-Fi is lost | The ESP32 tries again every 10 seconds |
| MQTT connection is lost | The ESP32 tries again every 4 seconds |
| No network | Up to 30 readings are stored in RAM and sent in order after reconnecting |
| Buffer is full | New readings are dropped and counted |
| Device disappears | The broker sends an offline message (MQTT Last Will) |
| No messages for 30 seconds | The dashboard shows the device as offline |

All timing uses `millis()`, with no `delay()` in the main loop.

**Limits:** the buffer holds about 30 seconds of readings and is lost if the power fails. MQTT QoS 0 is used, so the broker does not confirm each reading.

### 10. Power

- The system runs from USB 5V. The ESP32 board regulates this to 3.3V.
- Wi-Fi causes short current peaks, so a supply of at least 500 mA is recommended.
- The LED uses only a few milliamps through the 220Ω resistor.
- After a power failure, the ESP32 starts and reconnects by itself.
- The dashboard shows the reason for the last start, so a low-voltage reset is easy to notice.
- Wi-Fi stays on all the time, so this version is designed for USB power and not for a battery.

### 11. Security

- Wi-Fi details are kept in `secrets.h`, which `.gitignore` excludes from this repository.
- Only `secrets.example.h`, with placeholder values, is uploaded.
- The dashboard connects to the broker with an encrypted connection.
- The ESP32 connection to the broker is not encrypted, and the broker is public. Anyone who knows the topic can read or send messages, so only demo data is used. A real installation should use a private broker with TLS and a login.

### 12. Testing and Results

| Test | Result | Status |
|---|---|---|
| Wi-Fi and MQTT connection | Device appears online on the dashboard | Successful |
| Motion detection | LED turns on and the dashboard shows motion | Successful |
| Network outage | Readings are stored and the dashboard shows "No signal" | Successful |
| Automatic reconnection | ESP32 reconnects without a restart | Successful |
| Offline data delivery | All 18 stored readings arrived, with 0 lost | Successful |

All tests were done in the Wokwi simulator.

![Dashboard after recovery](Dashboard%20Recovered.jpg)

### 13. Conclusion

The project successfully demonstrates a complete IoT system with a device, a network connection and a live dashboard. It continues to collect readings during short network failures and clearly shows the user when something is wrong.

### Internship Details

**Organization:** UpStartInterns  
**Domain:** Embedded Systems & IoT  
**Project:** Complete IoT Monitoring System
