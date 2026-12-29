/**
 * Звук комнаты: голос репетитора и микрофон ученика.
 *
 * Голос играет через `AudioContext` этого же окна — только так подавление эха
 * Chromium вычитает его из микрофона, и репетитор не слышит сам себя.
 */

const RATE = 16_000;
const FRAME = 512;

export interface Clip {
  samples: Float32Array;
  sampleRate: number;
}

export class VoiceOut {
  private readonly context = new AudioContext();
  private readonly gain = this.context.createGain();
  private readonly meter = this.context.createAnalyser();
  private readonly wave = new Uint8Array(256);
  private source: AudioBufferSourceNode | null = null;
  private hushed = false;
  private pausing: ReturnType<typeof setTimeout> | null = null;
  private readonly tap = this.context.createMediaStreamDestination();
  /** То же, что играет из колонок, — микрофону для сравнения. */
  readonly playing = this.tap.stream;

  constructor() {
    this.meter.fftSize = 256;
    this.gain.connect(this.meter);
    this.meter.connect(this.context.destination);
    this.gain.connect(this.tap);
  }

  /** Проиграть до конца или до обрыва. */
  play(clip: Clip): Promise<void> {
    this.stop();
    if (!this.hushed && this.context.state === 'suspended') void this.context.resume();
    const buffer = this.context.createBuffer(1, Math.max(1, clip.samples.length), clip.sampleRate);
    buffer.copyToChannel(new Float32Array(clip.samples), 0);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    this.source = source;
    return new Promise((resolve) => {
      source.onended = () => {
        if (this.source === source) this.source = null;
        resolve();
      };
      source.start();
    });
  }

  private stop(): void {
    const { source } = this;
    this.source = null;
    try {
      source?.stop();
    } catch {
      // Ещё не начинал — останавливать нечего.
    }
  }

  /** Замолчать на полуслове, сохранив место. */
  hush(): void {
    this.hushed = true;
    const now = this.context.currentTime;
    this.gain.gain.cancelScheduledValues(now);
    this.gain.gain.setTargetAtTime(0, now, 0.012);
    this.pausing = setTimeout(() => void this.context.suspend(), 60);
  }

  unhush(): void {
    this.hushed = false;
    if (this.pausing) clearTimeout(this.pausing);
    void this.context.resume();
    const now = this.context.currentTime;
    this.gain.gain.cancelScheduledValues(now);
    this.gain.gain.setTargetAtTime(1, now, 0.03);
  }

  cut(): void {
    this.stop();
    this.unhush();
  }

  close(): void {
    this.stop();
    void this.context.close();
  }

  /** Громкость сейчас, 0…1 — для лампы. */
  level(): number {
    if (!this.source || this.hushed) return 0;
    this.meter.getByteTimeDomainData(this.wave);
    let sum = 0;
    for (const v of this.wave) sum += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / this.wave.length) * 4.5);
  }
}

const WORKLET = `
class Frames extends AudioWorkletProcessor {
  constructor() { super(); this.frame = new Float32Array(${FRAME}); this.at = 0; this.power = 0; }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    const playing = inputs[1] && inputs[1][0];
    if (!input) return true;
    for (let i = 0; i < input.length; i += 1) {
      this.frame[this.at] = input[i];
      if (playing) this.power += playing[i] * playing[i];
      this.at += 1;
      if (this.at === ${FRAME}) { this.port.postMessage({ frame: this.frame, playing: Math.sqrt(this.power / ${FRAME}) }); this.frame = new Float32Array(${FRAME}); this.at = 0; this.power = 0; }
    }
    return true;
  }
}
registerProcessor('frames', Frames);
`;

export class Microphone {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private wanted = false;
  private opening = false;
  private lastFrameAt = 0;
  private watch: ReturnType<typeof setInterval> | null = null;
  level = 0;

  constructor(
    private readonly playing: MediaStream,
    private readonly onFrame: (frame: Float32Array, playing: number) => void,
    private readonly onState: (ok: boolean, why?: string) => void,
  ) {}

  start(): void {
    this.wanted = true;
    void this.open();
    // Игра или другое окно могут отобрать микрофон: пробуем вернуть.
    this.watch ??= setInterval(() => {
      if (this.wanted && !this.opening && (!this.context || Date.now() - this.lastFrameAt > 5_000)) void this.open();
    }, 3_000);
  }

  stop(): void {
    this.wanted = false;
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    this.release();
  }

  private release(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.context?.close().catch(() => undefined);
    this.stream = null;
    this.context = null;
    this.level = 0;
  }

  private async open(): Promise<void> {
    this.opening = true;
    this.release();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const context = new AudioContext({ sampleRate: RATE });
      this.context = context;
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      await context.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(context, 'frames', { numberOfInputs: 2, numberOfOutputs: 0 });
      node.port.onmessage = ({ data }: MessageEvent<{ frame: Float32Array; playing: number }>) => {
        this.lastFrameAt = Date.now();
        let sum = 0;
        for (const v of data.frame) sum += v * v;
        this.level = Math.min(1, Math.sqrt(sum / FRAME) * 8);
        this.onFrame(data.frame, data.playing);
      };
      context.createMediaStreamSource(this.stream).connect(node, 0, 0);
      context.createMediaStreamSource(this.playing).connect(node, 0, 1);
      this.lastFrameAt = Date.now();
      if (!this.wanted) this.release();
      else this.onState(true);
    } catch (error) {
      this.release();
      this.onState(false, error instanceof Error ? error.message : String(error));
    } finally {
      this.opening = false;
    }
  }
}
