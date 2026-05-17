const ids = ["months", "days", "hours", "minutes", "seconds"];
const output = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
const soundToggle = document.getElementById("soundToggle");
const TICK_MS = 1000;

// Settings & Alarm Elements
const settingsToggle = document.getElementById("settingsToggle");
const settingsModal = document.getElementById("settingsModal");
const closeSettings = document.getElementById("closeSettings");
const applySettings = document.getElementById("applySettings");
const timerModeRadios = document.getElementsByName("timerMode");
const customTimerInputs = document.getElementById("customTimerInputs");
const timerMinutes = document.getElementById("timerMinutes");
const timerSeconds = document.getElementById("timerSeconds");
const timerTarget = document.getElementById("timerTarget");
const themeEnabledCheckbox = document.getElementById("themeEnabled");
const alarmEnabledCheckbox = document.getElementById("alarmEnabled");
const alarmSoundSelect = document.getElementById("alarmSound");
const alarmOverlay = document.getElementById("alarmOverlay");
const stopAlarmBtn = document.getElementById("stopAlarmBtn");
const alarmAudio = document.getElementById("alarmAudio");
const themeAudio = document.getElementById("themeAudio");
const tickAudio = document.getElementById("tickAudio");
const kickerText = document.getElementById("kickerText");

// Date & State
let defaultTargetDate = new Date(2026, 11, 18, 0, 0, 0);
let targetDate = defaultTargetDate;
let isCustomMode = false;
let alarmFired = false;

let audioEngine = null;
let isSoundOn = false;
let clockOffsetMs = Date.now() - performance.now();
let lastRenderedTick = null;
let lastRenderedValues = {};
let frameRequest = 0;

function pad(value) {
  return String(Math.max(0, value)).padStart(2, "0");
}

function diffParts(from, to) {
  if (to <= from) {
    return { months: 0, days: 0, hours: 0, minutes: 0, seconds: 0 };
  }

  let cursor = new Date(from);
  let months = 0;

  while (true) {
    const next = new Date(cursor);
    next.setMonth(next.getMonth() + 1);
    if (next > to) break;
    cursor = next;
    months += 1;
  }

  let remainder = Math.max(0, Math.floor((to - cursor) / 1000));
  const days = Math.floor(remainder / 86400);
  remainder -= days * 86400;
  const hours = Math.floor(remainder / 3600);
  remainder -= hours * 3600;
  const minutes = Math.floor(remainder / 60);
  const seconds = remainder - minutes * 60;

  return { months, days, hours, minutes, seconds };
}

function createImpulse(context) {
  const length = Math.floor(context.sampleRate * 1.35);
  const impulse = context.createBuffer(2, length, context.sampleRate);

  for (let channel = 0; channel < impulse.numberOfChannels; channel += 1) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < length; i += 1) {
      const decay = (1 - i / length) ** 3.1;
      data[i] = (Math.random() * 2 - 1) * decay * 0.58;
    }
  }

  return impulse;
}

function createNoiseBuffer(context, seconds) {
  const length = Math.floor(context.sampleRate * seconds);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0);

  for (let i = 0; i < length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }

  return buffer;
}

function createAudioEngine() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const context = new AudioContextClass({ latencyHint: "interactive" });
  const master = context.createGain();
  const dry = context.createGain();
  const wet = context.createGain();
  const reverb = context.createConvolver();
  const ambience = context.createGain();
  const ambienceFilter = context.createBiquadFilter();
  const compressor = context.createDynamicsCompressor();
  const clickNoise = createNoiseBuffer(context, 0.22);
  const scrapeNoise = createNoiseBuffer(context, 0.38);

  master.gain.value = 0.0001;
  dry.gain.value = 0.92;
  wet.gain.value = 0.23;
  ambience.gain.value = 0.0001;
  ambienceFilter.type = "lowpass";
  ambienceFilter.frequency.value = 160;
  reverb.buffer = createImpulse(context);
  compressor.threshold.value = -18;
  compressor.knee.value = 18;
  compressor.ratio.value = 5;
  compressor.attack.value = 0.004;
  compressor.release.value = 0.22;

  dry.connect(compressor);
  wet.connect(reverb);
  reverb.connect(compressor);
  ambience.connect(ambienceFilter);
  ambienceFilter.connect(compressor);
  compressor.connect(master);
  master.connect(context.destination);

  const bass = context.createOscillator();
  const bassMod = context.createOscillator();
  const bassModGain = context.createGain();
  const sub = context.createOscillator();

  bass.type = "sine";
  bass.frequency.value = 38;
  sub.type = "sine";
  sub.frequency.value = 19;
  bassMod.frequency.value = 0.08;
  bassModGain.gain.value = 3;
  bassMod.connect(bassModGain);
  bassModGain.connect(bass.frequency);
  bass.connect(ambience);
  sub.connect(ambience);
  bass.start();
  sub.start();
  bassMod.start();

  function envelope(gain, now, peak, attack, release) {
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + release);
  }

  function playTick() {
    if (tickAudio) {
      tickAudio.currentTime = 0;
      tickAudio.play().catch((e) => console.log("Tick sound play blocked by browser:", e));
    }
  }

  function start() {
    const now = context.currentTime;
    master.gain.cancelScheduledValues(now);
    ambience.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(0.92, now, 0.035);
    ambience.gain.setTargetAtTime(0.055, now, 0.25);
  }

  function stop() {
    const now = context.currentTime;
    master.gain.cancelScheduledValues(now);
    ambience.gain.cancelScheduledValues(now);
    master.gain.setTargetAtTime(0.0001, now, 0.08);
    ambience.gain.setTargetAtTime(0.0001, now, 0.16);
  }

  return { context, playTick, start, stop };
}

function preloadAudioEngine() {
  if (audioEngine) return;

  try {
    audioEngine = createAudioEngine();
  } catch {
    audioEngine = null;
  }
}

function setStaticDigits(element, value) {
  element.innerHTML = value
    .split("")
    .map((digit) => `<span class="digit">${digit}</span>`)
    .join("");
}

function scrollDigit(digitElement, previousDigit, nextDigit) {
  digitElement.classList.remove("is-ticking");
  digitElement.innerHTML = `
    <span class="digit-scroll" aria-hidden="true">
      <span>${nextDigit}</span>
      <span>${previousDigit}</span>
    </span>
  `;
  void digitElement.offsetWidth;
  digitElement.classList.add("is-ticking");

  const settle = (event) => {
    if (event.animationName !== "digitScroll") return;
    digitElement.textContent = nextDigit;
    digitElement.classList.remove("is-ticking");
  };

  digitElement.addEventListener("animationend", settle, { once: true });
}

function scrollNumber(element, previousValue, nextValue) {
  const previousDigits = previousValue.split("");
  const nextDigits = nextValue.split("");

  if (element.children.length !== nextDigits.length) {
    setStaticDigits(element, previousValue);
  }

  nextDigits.forEach((nextDigit, index) => {
    const digitElement = element.children[index];
    const previousDigit = previousDigits[index];

    if (previousDigit !== nextDigit) {
      scrollDigit(digitElement, previousDigit, nextDigit);
    }
  });

  element.classList.remove("is-ticking");
  void element.offsetWidth;
  element.classList.add("is-ticking");
}

function triggerAlarm() {
  if (alarmEnabledCheckbox.checked) {
    alarmOverlay.classList.add("is-active");
    // Pause background theme audio to allow the alarm to dominate
    themeAudio.pause();
    
    // Set selected alarm audio track
    alarmAudio.src = alarmSoundSelect.value;
    alarmAudio.currentTime = 0;
    alarmAudio.play().catch((e) => console.log("Alarm sound blocked by browser:", e));
  }
}

function renderTick(wallNowMs, shouldTick) {
  const now = new Date(wallNowMs);

  // Trigger alarm if the target date is reached
  if (now >= targetDate && !alarmFired) {
    alarmFired = true;
    triggerAlarm();
  }

  const parts = diffParts(now, targetDate);
  let tickPlayed = false;

  ids.forEach((id) => {
    const nextValue = pad(parts[id]);
    const previousValue = lastRenderedValues[id];

    if (previousValue === undefined) {
      setStaticDigits(output[id], nextValue);
      lastRenderedValues[id] = nextValue;
      return;
    }

    if (previousValue !== nextValue) {
      if (shouldTick && !tickPlayed && isSoundOn && audioEngine) {
        audioEngine.playTick();
        tickPlayed = true;
      }

      scrollNumber(output[id], previousValue, nextValue);
      lastRenderedValues[id] = nextValue;
    }
  });
}

function calibratedWallTime(frameNowMs) {
  const measuredOffset = Date.now() - performance.now();
  clockOffsetMs += (measuredOffset - clockOffsetMs) * 0.015;
  return clockOffsetMs + frameNowMs;
}

function masterClockLoop(frameNowMs) {
  const wallNowMs = calibratedWallTime(frameNowMs);
  const tickKey = Math.floor(wallNowMs / TICK_MS);

  if (tickKey !== lastRenderedTick) {
    const shouldTick = lastRenderedTick !== null;
    lastRenderedTick = tickKey;
    renderTick(wallNowMs, shouldTick);
  }

  frameRequest = window.requestAnimationFrame(masterClockLoop);
}

async function toggleSound() {
  if (!audioEngine) {
    preloadAudioEngine();
  }

  if (!audioEngine) return;

  if (audioEngine.context.state === "suspended") {
    await audioEngine.context.resume();
  }

  isSoundOn = !isSoundOn;

  if (isSoundOn) {
    audioEngine.start();
    // Play cinematic theme music if unmuted and enabled
    if (themeEnabledCheckbox.checked && !alarmFired) {
      themeAudio.play().catch((e) => console.log("Theme music blocked by browser:", e));
    }

    // Unlock HTML5 tickAudio so it can play inside the requestAnimationFrame loop
    if (tickAudio) {
      tickAudio.play().then(() => {
        tickAudio.pause();
        tickAudio.currentTime = 0;
      }).catch((e) => console.log("Tick audio unlock failed:", e));
    }

    // Unlock HTML5 alarmAudio
    if (alarmAudio) {
      alarmAudio.play().then(() => {
        alarmAudio.pause();
        alarmAudio.currentTime = 0;
      }).catch((e) => console.log("Alarm audio unlock failed:", e));
    }
  } else {
    audioEngine.stop();
    // Pause cinematic theme music
    themeAudio.pause();
  }

  soundToggle.setAttribute("aria-pressed", String(isSoundOn));
  soundToggle.title = isSoundOn ? "Stop sound" : "Start sound";
}

soundToggle.addEventListener("click", toggleSound);

// ==========================================================================
// Settings Modal & Alarm Event Listeners
// ==========================================================================

// Toggle Settings Modal
settingsToggle.addEventListener("click", () => {
  settingsModal.classList.add("is-open");
});

closeSettings.addEventListener("click", () => {
  settingsModal.classList.remove("is-open");
});

// Close modal when clicking outside content
window.addEventListener("click", (e) => {
  if (e.target === settingsModal) {
    settingsModal.classList.remove("is-open");
  }
});

// Show/Hide custom inputs based on radio buttons
timerModeRadios.forEach((radio) => {
  radio.addEventListener("change", (e) => {
    if (e.target.value === "custom") {
      customTimerInputs.style.display = "block";
    } else {
      customTimerInputs.style.display = "none";
    }
  });
});

// Set default target date to current datetime + 5 minutes
const nowForInput = new Date();
nowForInput.setMinutes(nowForInput.getMinutes() + 5);
const padZero = (n) => String(n).padStart(2, "0");
timerTarget.value = `${nowForInput.getFullYear()}-${padZero(nowForInput.getMonth() + 1)}-${padZero(nowForInput.getDate())}T${padZero(nowForInput.getHours())}:${padZero(nowForInput.getMinutes())}`;

// Apply Settings
applySettings.addEventListener("click", () => {
  const selectedMode = document.querySelector('input[name="timerMode"]:checked').value;
  
  if (selectedMode === "default") {
    // Reset to default Doomsday
    targetDate = defaultTargetDate;
    isCustomMode = false;
    kickerText.textContent = "DOOMSDAY IS COMING";
  } else {
    isCustomMode = true;
    alarmFired = false;
    
    // Check if target date is set or duration
    const targetVal = timerTarget.value;
    if (targetVal) {
      targetDate = new Date(targetVal);
      kickerText.textContent = "CUSTOM COUNTDOWN";
    } else {
      // Calculate from minutes & seconds duration input
      const mins = parseInt(timerMinutes.value, 10) || 0;
      const secs = parseInt(timerSeconds.value, 10) || 0;
      const durationMs = (mins * 60 + secs) * 1000;
      targetDate = new Date(Date.now() + durationMs);
      kickerText.textContent = "TIMER RUNNING";
    }
  }
  
  // Clear last rendered tick to force rerender
  lastRenderedTick = null;
  lastRenderedValues = {};
  
  // Reset alarm if any
  alarmFired = false;
  alarmAudio.pause();
  alarmAudio.currentTime = 0;
  alarmOverlay.classList.remove("is-active");

  // Handle theme music playback immediately based on settings
  if (isSoundOn && themeEnabledCheckbox.checked && !alarmFired) {
    themeAudio.play().catch((e) => console.log("Theme music play failed:", e));
  } else {
    themeAudio.pause();
  }

  // Close modal
  settingsModal.classList.remove("is-open");
  
  // Automatically ensure sound engine is preloaded so user gets immersive ticks
  preloadAudioEngine();
});

// Dismiss Alarm Button
stopAlarmBtn.addEventListener("click", () => {
  alarmAudio.pause();
  alarmAudio.currentTime = 0;
  alarmOverlay.classList.remove("is-active");
  
  // Reset to default Doomsday mode
  targetDate = defaultTargetDate;
  isCustomMode = false;
  kickerText.textContent = "DOOMSDAY IS COMING";
  lastRenderedTick = null;
  lastRenderedValues = {};
  
  // Select default radio mode in modal
  document.querySelector('input[name="timerMode"][value="default"]').checked = true;
  customTimerInputs.style.display = "none";

  // Resume background theme music if unmuted and enabled
  if (isSoundOn && themeEnabledCheckbox.checked) {
    themeAudio.currentTime = 0;
    themeAudio.play().catch((e) => console.log("Theme music resume failed:", e));
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    clockOffsetMs = Date.now() - performance.now();
    lastRenderedTick = null;
  }
});

preloadAudioEngine();
renderTick(Date.now(), false);
frameRequest = window.requestAnimationFrame(masterClockLoop);
