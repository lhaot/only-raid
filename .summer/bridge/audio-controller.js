// Shared by the development bridge and the document-start script in WKWebView.
// Loading the bridge in an exported game must not install any audio hooks.
globalThis.__summerInstallGameAudio = function (win) {
  if (win.__summerGameAudioInstalled) return;
  const state = win.__summerGameAudioState ?? { muted: false, volume: 1 };
  const gain = () => state.muted || state.volume <= 0.001 ? 0 : state.volume;
  const masters = new WeakMap();
  const activeGains = new Set();
  const nodes = globalThis.AudioNode?.prototype;
  if (nodes) {
    const { connect, disconnect } = nodes;
    nodes.connect = function (destination, ...ports) {
      const ctx = this.context;
      if (destination !== ctx.destination) return connect.call(this, destination, ...ports);
      let master = masters.get(ctx);
      if (!master) {
        try {
          master = ctx.createGain();
          master.gain.value = gain();
          connect.call(master, destination);
        } catch {
          return connect.call(this, destination, ...ports);
        }
        masters.set(ctx, master);
        activeGains.add(master);
      }
      connect.call(this, master, ...ports);
      return destination;
    };
    nodes.disconnect = function (...args) {
      const master = masters.get(this.context);
      if (!master || args[0] !== this.context.destination) return disconnect.apply(this, args);
      // A game can have connected outputs before the development bridge attached.
      try {
        disconnect.call(this, master, ...args.slice(1));
      } catch (error) {
        if (error.name !== 'InvalidAccessError') throw error;
        return disconnect.apply(this, args);
      }
      try {
        return disconnect.apply(this, args);
      } catch (error) {
        if (error.name !== 'InvalidAccessError') throw error;
      }
    };
  }

  const media = globalThis.HTMLMediaElement?.prototype;
  const authored = new WeakMap();
  const tracked = new Set();
  let applyMedia;
  if (media) {
    const volume = Object.getOwnPropertyDescriptor(media, 'volume');
    const muted = Object.getOwnPropertyDescriptor(media, 'muted');
    function remember(el) {
      let mix = authored.get(el);
      if (!mix) {
        mix = { volume: volume.get.call(el), muted: muted.get.call(el) };
        authored.set(el, mix);
        tracked.add(new WeakRef(el));
      }
      return mix;
    }
    function apply(el) {
      const mix = remember(el);
      const level = gain();
      const outputVolume = mix.volume * level;
      const outputMuted = mix.muted || level === 0;
      if (volume.get.call(el) !== outputVolume) volume.set.call(el, outputVolume);
      if (muted.get.call(el) !== outputMuted) muted.set.call(el, outputMuted);
    }
    for (const [name, prop] of [['volume', volume], ['muted', muted]]) {
      Object.defineProperty(media, name, {
        ...prop,
        set(value) {
          const mix = remember(this);
          prop.set.call(this, value);
          mix[name] = prop.get.call(this);
          apply(this);
        },
      });
    }
    const play = media.play;
    media.play = function (...args) {
      apply(this);
      return play.apply(this, args);
    };
    applyMedia = () => {
      for (const el of document.querySelectorAll('audio, video')) remember(el);
      for (const ref of tracked) {
        const el = ref.deref();
        if (el) apply(el);
        else tracked.delete(ref);
      }
    };
  }
  win.__summerSetGameAudio = (muted, volume) => {
    state.muted = Boolean(muted);
    state.volume = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;
    win.__summerGameAudioState = { ...state };
    for (const master of activeGains) {
      if (master.context.state === 'closed') activeGains.delete(master);
      else master.gain.value = gain();
    }
    applyMedia?.();
    return { ...state };
  };
  win.__summerGameAudioInstalled = true;
  win.__summerSetGameAudio(state.muted, state.volume);
};
