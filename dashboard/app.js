// ---------------- CONFIGURATION ----------------
const BROKER_URL = "wss://broker.emqx.io:8084/mqtt";
const TOPIC_MOTION = "upstartinterns/godwin27/iot-monitor/motion";
const TOPIC_STATUS = "upstartinterns/godwin27/iot-monitor/status";

const DIAL_SIZE = 60;         // Readings shown around the dial
const HISTORY_SIZE = 50;      // Events kept in the table
const SILENCE_LIMIT = 30000;  // No message for this long (ms) = offline

// ---------------- STATE ----------------
let brokerConnected = false;
let device = "waiting";       // waiting, online or offline
let lastMessageAt = Date.now();
let lastReading = null;
let recovered = 0;            // Stored readings received since the last outage
let clockOffset = null;       // Real time minus device uptime
let bufferSize = 30;
const readings = [];

const $ = (id) => document.getElementById(id);
const setText = (id, text) => {
  // Only touch the page when the text changes, so screen readers are not flooded
  if ($(id).textContent !== String(text)) $(id).textContent = text;
};
const setLevel = (id, level) => { $(id).dataset.level = level; };
const timeText = (ms) => new Date(ms).toLocaleTimeString("en-GB");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

// ---------------- EVENT HISTORY ----------------
function addEvent(type, event, detail, at = Date.now()) {
  $("history").querySelector(".empty")?.remove();

  // Newest first, using the time the event really happened
  const rows = [...$("history").rows];
  const place = rows.findIndex((r) => Number(r.dataset.at) <= at);
  const row = $("history").insertRow(place);
  row.dataset.at = at;
  row.dataset.type = type;

  for (const text of [timeText(at), event, detail]) {
    row.insertCell().textContent = text;
  }
  while ($("history").rows.length > HISTORY_SIZE) $("history").deleteRow(-1);
}

// ---------------- RADAR DIAL ----------------
const SVG = "http://www.w3.org/2000/svg";
const ticks = [];

function buildDial() {
  for (let i = 0; i < DIAL_SIZE; i++) {
    const tick = document.createElementNS(SVG, "g");
    tick.setAttribute("transform", `rotate(${i * (360 / DIAL_SIZE)})`);
    tick.setAttribute("class", "tick");

    const mark = document.createElementNS(SVG, "line");
    mark.setAttribute("y1", -150);
    mark.setAttribute("y2", -156);

    const dot = document.createElementNS(SVG, "circle");
    dot.setAttribute("cy", -194);
    dot.setAttribute("r", 3);

    // Invisible wide line, so small marks are easy to point at
    const hit = document.createElementNS(SVG, "line");
    hit.setAttribute("class", "hit");
    hit.setAttribute("y1", -145);
    hit.setAttribute("y2", -199);

    tick.append(mark, dot, hit);
    tick.addEventListener("mouseenter", () => {
      const r = readings.find((x) => x.sequence % DIAL_SIZE === i);
      if (r) setText("stripNote", describe(r));
    });
    ticks.push(tick);
  }
  $("ticks").append(...ticks);
  $("ticks").addEventListener("mouseleave", drawDialNote);
}

function describe(r) {
  return `Reading ${r.sequence} at ${timeText(r.at)}: ` +
         `${r.motion ? "motion" : "no motion"}${r.buffered ? ", stored while offline" : ""}`;
}

function drawDialNote() {
  const withMotion = readings.filter((r) => r.motion).length;
  setText("stripNote", readings.length
    ? `Motion in ${withMotion} of the last ${readings.length} readings`
    : "No readings yet");
}

function drawDial() {
  const newest = lastReading ? lastReading.sequence : 0;
  const bySlot = new Map(readings.map((r) => [r.sequence % DIAL_SIZE, r]));

  ticks.forEach((tick, i) => {
    const r = bySlot.get(i);
    const kind = !r ? "" : r.motion ? " motion" : " none";
    tick.setAttribute("class", `tick${kind}${r && r.buffered ? " stored" : ""}`);
    tick.firstChild.setAttribute("y2", r && r.motion ? -182 : -156);
    // Older readings fade, like a radar trace
    tick.style.opacity = r ? 1 - 0.65 * ((newest - r.sequence) / DIAL_SIZE) : 1;
  });

  $("sweep").style.transform = `rotate(${newest * (360 / DIAL_SIZE)}deg)`;
  drawDialNote();
}

// ---------------- CURRENT STATE ----------------
function drawState() {
  let state, title, note;

  if (!brokerConnected) {
    [state, title, note] = ["waiting", "No connection", "Connecting to the MQTT broker"];
  } else if (device === "offline") {
    [state, title, note] = ["offline", "No signal", "If it has power, the device is storing readings"];
  } else if (device === "waiting" || !lastReading) {
    [state, title, note] = ["waiting", "Waiting", "Start the device to see live readings"];
  } else if (lastReading.buffered) {
    // These readings are old, so do not show them as the current state
    [state, title, note] = ["waiting", "Catching up", "Receiving readings stored while offline"];
  } else if (lastReading.motion) {
    [state, title, note] = ["motion", "Motion detected", `Reading ${lastReading.sequence}`];
  } else {
    [state, title, note] = ["clear", "No motion", `Reading ${lastReading.sequence}`];
  }

  document.body.dataset.state = state;
  setText("heroState", title);
  setText("heroNote", note);
  drawPath(state);
}

// ---------------- SIGNAL PATH ----------------
function drawPath(state) {
  const online = brokerConnected && device === "online";
  const lost = brokerConnected && device === "offline";

  // What the sensor sees is only known while live readings arrive
  const live = state === "motion" || state === "clear";
  setText("sensor", state === "motion" ? "Motion" : live ? "No motion" : "Unknown");
  setLevel("sensorNode", state === "motion" ? "motion" : live ? "ok" : "idle");
  setLevel("linkSensor", online ? "ok" : "idle");

  setText("device", online ? "Online" : lost ? "Offline" : brokerConnected ? "Waiting" : "Unknown");
  setLevel("deviceNode", online ? "ok" : lost ? "fault" : "idle");
  setLevel("linkDevice", online ? "ok" : lost ? "fault" : "idle");

  setText("broker", brokerConnected ? "Connected" : "Connecting");
  setLevel("brokerNode", brokerConnected ? "ok" : "fault");
  setLevel("linkBroker", brokerConnected ? "ok" : "fault");
  setLevel("screenNode", brokerConnected ? "ok" : "idle");
}

// Send a dot along the path for each reading that arrives
function pulse(motion) {
  if (reducedMotion.matches || document.hidden) return;

  ["linkSensor", "linkDevice", "linkBroker"].forEach((id, i) => {
    const dot = $(id).firstElementChild;
    dot.style.background = `var(${motion ? "--motion" : "--ok"})`;
    dot.animate(
      [{ left: "0%", opacity: 1 }, { left: "calc(100% - 12px)", opacity: 1 }],
      { duration: 260, delay: i * 260, easing: "linear" },
    );
  });
}

// ---------------- DEVICE AND BROKER ----------------
function drawBuffer(count) {
  // The device cannot report its buffer while it is offline
  setText("buffer", count === null ? "Unknown" : `${count} / ${bufferSize}`);
  setText("bufferNote", count === null ? "Shown again after reconnecting"
    : count ? "Sending stored readings" : "Nothing waiting");

  $("cells").replaceChildren(...Array.from({ length: bufferSize }, (_, i) => {
    const cell = document.createElement("i");
    if (i < count) cell.className = "full";
    return cell;
  }));
}

function setDevice(next, detail) {
  if (next !== device) {
    if (next === "offline") {
      recovered = 0;
      drawBuffer(null);
    }
    const online = next === "online";
    addEvent(online ? "ok" : "fault", online ? "Device online" : "Device offline", detail);
    device = next;
  }
  drawState();
}

function setBroker(connected) {
  if (connected !== brokerConnected) {
    addEvent(connected ? "ok" : "fault",
             connected ? "Dashboard connected" : "Dashboard disconnected", "MQTT broker");
  }
  brokerConnected = connected;
  lastMessageAt = Date.now();
  drawState();
}

// ---------------- INCOMING MESSAGES ----------------
function onReading(data) {
  if (!Number.isInteger(data.sequence) || data.sequence < 0 ||
      !Number.isFinite(data.uptime_ms)) return;

  const reading = {
    sequence: data.sequence,
    motion: data.motion === 1,
    buffered: data.buffered === true,
    at: Date.now(),
  };
  // A stored reading is older than its arrival, so work out when it was taken
  if (reading.buffered && clockOffset !== null) {
    reading.at = clockOffset + data.uptime_ms;
  }

  if (lastReading && reading.sequence < lastReading.sequence) {
    addEvent("info", "Device restarted", "Reading numbers started again");
    readings.length = 0;
    lastReading = null;
  }

  const hadMotion = lastReading ? lastReading.motion : false;
  if (reading.motion !== hadMotion) {
    addEvent(reading.motion ? "motion" : "info",
             reading.motion ? "Motion detected" : "Motion ended",
             `Reading ${reading.sequence}${reading.buffered ? ", stored while offline" : ""}`,
             reading.at);
  }

  lastReading = reading;
  readings.push(reading);
  while (readings[0].sequence <= reading.sequence - DIAL_SIZE) readings.shift();

  setDevice("online", "Receiving readings");

  if (reading.buffered) {
    recovered++;
  } else if (recovered > 0) {
    addEvent("ok", "Stored readings received", `${recovered} readings recovered`);
    recovered = 0;
  }

  drawDial();
  pulse(reading.motion);
}

function uptimeText(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`;
}

const RESET_TEXT = {
  power_on: "Power on",
  brownout: "Low voltage",
  software: "Software restart",
  crash: "Firmware crash",
  watchdog: "Watchdog restart",
  other: "Other",
};

function onStatus(data, retained) {
  if (data.device === "offline") {
    setDevice("offline", "Connection lost");
    return;
  }
  if (data.device !== "online") return;

  const number = (v) => (Number.isFinite(v) ? v : 0);
  const rssi = number(data.rssi);

  bufferSize = Math.min(100, Math.max(1, Math.round(number(data.buffer_size)) || 30));
  drawBuffer(number(data.buffer));
  setText("events", number(data.motion_events));
  setText("signal", `${rssi} dBm`);
  $("bars").dataset.bars = rssi > -60 ? 4 : rssi > -70 ? 3 : rssi > -80 ? 2 : 1;
  setText("uptime", uptimeText(number(data.uptime_ms)));
  setText("reconnects", Math.max(0, number(data.mqtt_connections) - 1));
  setText("dropped", number(data.dropped));
  setText("reset", RESET_TEXT[data.reset] || "Unknown");

  // A retained message is the last known status, not proof the device is on now
  if (retained) return;

  clockOffset = Date.now() - number(data.uptime_ms);
  setDevice("online", "Status received");
}

// ---------------- CLOCK AND SILENCE CHECK ----------------
function tick() {
  const now = Date.now();
  setText("clock", timeText(now));

  if (lastReading) {
    const seconds = Math.round((now - lastMessageAt) / 1000);
    setText("lastMessage", !brokerConnected ? "No data"
      : seconds < 5 ? "Receiving" : `Data ${seconds} s ago`);
  }
  if (brokerConnected && device !== "offline" && now - lastMessageAt > SILENCE_LIMIT) {
    setDevice("offline", "No messages received");
  }
}

buildDial();
tick();
setInterval(tick, 1000);

// ---------------- MQTT CONNECTION ----------------
const client = mqtt.connect(BROKER_URL, {
  clientId: `godwin27-iot-monitor-web-${Math.random().toString(16).slice(2, 10)}`,
  reconnectPeriod: 4000,
});

client.on("connect", () => {
  setBroker(true);
  client.subscribe([TOPIC_MOTION, TOPIC_STATUS]);
});
client.on("close", () => setBroker(false));
client.on("error", (error) => console.error("MQTT error:", error.message));

client.on("message", (topic, payload, packet) => {
  let data;
  try {
    data = JSON.parse(payload.toString());
  } catch {
    return; // Public broker: ignore anything that is not our JSON
  }
  if (!data || typeof data !== "object") return;

  if (!packet.retain) lastMessageAt = Date.now();
  if (topic === TOPIC_MOTION) onReading(data);
  if (topic === TOPIC_STATUS) onStatus(data, packet.retain);
});
