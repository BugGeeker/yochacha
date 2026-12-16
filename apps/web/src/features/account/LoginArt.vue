<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const desktop = window.matchMedia("(min-width: 871px)");
const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
const connection = (
  navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }
).connection;
const limited =
  connection?.saveData ||
  ["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "");
const visible = ref(false);
const animate = ref(false);
const coverReady = ref(false);
const playing = ref(false);
const video = ref<HTMLVideoElement>();

function update() {
  visible.value = desktop.matches;
  animate.value =
    visible.value && motion.matches && !limited && !document.hidden;
  if (!animate.value) stop();
}

function stop() {
  playing.value = false;
  // Release the media request promptly when leaving the login page.
  if (video.value) {
    video.value.removeAttribute("src");
    video.value.load();
  }
}

let frame: number;
onMounted(() => {
  // Leave the first paint to the form, even when the artwork is cached.
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      update();
      desktop.addEventListener("change", update);
      motion.addEventListener("change", update);
      document.addEventListener("visibilitychange", update);
    });
  });
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  desktop.removeEventListener("change", update);
  motion.removeEventListener("change", update);
  document.removeEventListener("visibilitychange", update);
  stop();
});
</script>

<template>
  <div class="login-album">
    <div v-if="visible" class="album-frame">
      <img
        src="./login-album.webp"
        alt=""
        decoding="async"
        fetchpriority="low"
        @load="coverReady = true"
        @error="coverReady = true"
      />
      <video
        v-if="coverReady && animate"
        ref="video"
        src="./login-album.mp4"
        :class="{ playing }"
        muted
        autoplay
        playsinline
        loop
        disablepictureinpicture
        @playing="playing = true"
        @error="playing = false"
      />
    </div>
  </div>
</template>
