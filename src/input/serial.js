// Web Serial reader for the Pico 2 + joystick + thrust button (firmware/code.py).
// The Pico sends "x,y,button" lines (x, y = 0..1023, about 512 centered; button = 1 while held).
// Outputs the same { pitch, yaw, button, dev } controls object as input/keyboard.js.
//
// A joystick reports a POSITION, so pitch and yaw are turn RATES: holding the stick to one side
// keeps the ship turning, at up to turnRate radians per second (keyboard.js uses the same 0.8).

export function createSerialInput({
  turnRate = 0.8,   // radians per second at full tilt (matches the keyboard)
  deadzone = 0.08,  // ignore small wobble around center
  invertY = true,   // most modules read "up" as a lower number
} = {}) {
  let port = null;
  let connected = false;

  let rawX = 512;
  let rawY = 512;
  let button = false;
  let tapped = false; // pressed since the last read, even if already released

  // Calibrated center, measured from the first reading (don't touch the stick while it connects)
  let centerX = null;
  let centerY = null;

  async function open(p) {
    port = p;
    await port.open({ baudRate: 115200 }); // ignored for USB, but required
    connected = true;
    readLoop();
  }

  // First time: must be called from a click or key press (the browser shows a port picker)
  async function connect() {
    const p = await navigator.serial.requestPort();
    await open(p);
  }

  // Later visits: reconnects to an already-approved Pico without a prompt
  async function autoConnect() {
    if (!navigator.serial) return;
    const ports = await navigator.serial.getPorts();
    if (ports.length > 0) await open(ports[0]);
  }

  async function readLoop() {
    const decoder = new TextDecoderStream();
    port.readable.pipeTo(decoder.writable).catch(() => {});
    const reader = decoder.readable.getReader();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          parseLine(line);
        }
      }
    } catch (err) {
      console.warn('[serial] read stopped:', err);
    } finally {
      connected = false;
      reader.releaseLock();
    }
  }

  function parseLine(line) {
    const parts = line.split(',');
    if (parts.length !== 3) return;
    const [x, y, b] = parts.map(Number);
    if ([x, y, b].some(Number.isNaN)) return;
    rawX = x;
    rawY = y;
    button = b === 1;
    if (button) tapped = true;
    if (centerX === null) {
      centerX = x;
      centerY = y;
    }
  }

  // Raw reading -> -1..1 around the calibrated center, with a deadzone
  function axis(raw, center) {
    const span = raw >= center ? 1023 - center : center;
    let v = (raw - center) / Math.max(span, 1);
    v = Math.max(-1, Math.min(1, v));
    if (Math.abs(v) < deadzone) return 0;
    return (Math.sign(v) * (Math.abs(v) - deadzone)) / (1 - deadzone);
  }

  return {
    connect,
    autoConnect,
    get connected() {
      return connected;
    },
    // dt in seconds; pitch / yaw = radians to turn this frame
    read(dt) {
      if (!connected || centerX === null) return { pitch: 0, yaw: 0, button: false, dev: [] };
      const x = axis(rawX, centerX);
      let y = axis(rawY, centerY);
      if (invertY) y = -y;
      const out = { pitch: y * turnRate * dt, yaw: x * turnRate * dt, button: button || tapped, dev: [] };
      tapped = false;
      return out;
    },
  };
}
