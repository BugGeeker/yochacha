<script setup lang="ts">
import { ref } from "vue";
import { RefreshCw, RotateCcw } from "@lucide/vue";

const pressing = ref(false);
const labels = {
  ready: "播放",
  loading: "正在缓冲",
  playing: "正在播放",
  paused: "继续播放",
  ended: "重新播放",
  error: "重试播放",
};
export type VideoPlayState = keyof typeof labels;

defineProps<{ state: VideoPlayState; name: string; visible: boolean }>();
defineEmits<{ activate: [] }>();
</script>

<template>
  <button
    type="button"
    class="read-play"
    :class="{ away: !visible, pressing }"
    @pointerdown="pressing = $event.pointerType !== 'mouse'"
    @pointerup="pressing = false"
    @pointercancel="pressing = false"
    @lostpointercapture="pressing = false"
    :data-state="state"
    :aria-label="$t(labels[state]) + ' ' + name"
    :aria-busy="state === 'loading'"
    :aria-hidden="state === 'playing'"
    :disabled="state === 'playing' || state === 'loading'"
    @click="$emit('activate')"
  >
    <span class="disc" aria-hidden="true">
      <RotateCcw v-if="state === 'ended'" />
      <RefreshCw v-else-if="state === 'error'" />
      <svg v-else class="triangle" viewBox="0 0 32 32" fill="currentColor">
        <path
          d="M6 5.1c0-2.4 2.6-3.9 4.7-2.7l18 10.9a3.16 3.16 0 0 1 0 5.4l-18 10.9C8.6 30.8 6 29.3 6 26.9Z"
        />
      </svg>
    </span>
  </button>
</template>

<style scoped>
.read-play {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  container-type: size;
  color: white;
  opacity: 1;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  outline: none;
}
.disc {
  position: relative;
  display: grid;
  place-items: center;
  width: clamp(60px, 18vw, 92px);
  width: clamp(60px, 32cqmin, 92px);
  aspect-ratio: 1;
  border-radius: 50%;
  border: 1px solid #ffffff5c;
  background: #101118a6;
  -webkit-backdrop-filter: blur(14px);
  backdrop-filter: blur(14px);
  box-shadow:
    0 4px 18px #08091138,
    inset 0 1px #ffffff17;
}
.disc svg {
  width: 46%;
  height: 46%;
  filter: drop-shadow(0 1px 2px #08091136);
}
.disc .triangle {
  width: 51%;
  height: 51%;
}
.read-play:focus-visible .disc {
  outline: 3px solid white;
  outline-offset: 4px;
}
.read-play:disabled,
.read-play[data-state="paused"] {
  pointer-events: none;
}
.read-play[data-state="paused"] .disc {
  pointer-events: auto;
}
.read-play[data-state="playing"],
.read-play.away:not(:focus-visible) {
  opacity: 0;
}
.read-play[data-state="loading"] .triangle {
  opacity: 0.65;
  transform: scale(0.76);
}
.read-play[data-state="loading"] .disc::after {
  content: "";
  position: absolute;
  inset: -2px;
  border-radius: inherit;
  border: 3px solid transparent;
  border-top-color: currentColor;
  border-right-color: currentColor;
}

@media (hover: hover) and (pointer: fine) {
  .read-play:enabled:hover .disc {
    background: #1a1b23c9;
    border-color: #ffffff94;
  }
}
.read-play:enabled:is(:active, .pressing) .disc {
  background: #0d0e14cf;
}
@media (prefers-reduced-motion: no-preference) {
  .read-play {
    transition: opacity 180ms ease;
  }
  .disc {
    transition:
      transform 280ms var(--motion-out),
      background-color 180ms,
      border-color 180ms;
  }
  .triangle {
    transition:
      transform 180ms var(--motion-out),
      opacity 150ms;
  }
  @media (hover: hover) and (pointer: fine) {
    .read-play:enabled:hover .disc {
      transform: scale(1.06);
    }
  }
  .read-play:enabled:is(:active, .pressing) .disc {
    transform: scale(0.9);
    transition-duration: 90ms;
  }
  .read-play[data-state="playing"] .disc {
    transform: scale(1.18);
  }
  .read-play.away .disc {
    transform: scale(0.8);
  }
  .read-play[data-state="loading"]:not(.away) .disc::after {
    animation: buffering 850ms linear infinite;
  }
  .disc .lucide {
    animation: return-icon 340ms var(--motion-out);
  }
  @starting-style {
    .read-play {
      opacity: 0;
    }
    .disc {
      transform: scale(0.8);
    }
  }
}
@keyframes buffering {
  to {
    transform: rotate(1turn);
  }
}
@keyframes return-icon {
  from {
    opacity: 0;
    transform: rotate(-55deg) scale(0.75);
  }
}
</style>
