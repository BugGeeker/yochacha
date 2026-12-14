<script setup lang="ts">
import { Images } from "@yochacha/ui";
import { listImageUrl } from "../media/useReadingQuality";
import { type Card } from "@yochacha/api-client";
import { coverPosition } from "../media/coverPosition";
defineProps<{ current?: Card; manual: boolean; picking: boolean }>();
const emit = defineEmits<{ auto: []; pick: []; preview: [] }>();
</script>
<template>
  <section class="cover">
    <div class="row">
      <strong>{{ $t("封面") }}</strong>
      <div class="switch inline">
        <button
          type="button"
          :aria-pressed="!manual && !picking"
          @click="emit('auto')"
        >
          {{ $t("自动选择") }}
        </button>
        <button
          type="button"
          :aria-pressed="manual || picking"
          :disabled="!current"
          @click="emit('pick')"
        >
          {{ $t("手动选择") }}
        </button>
      </div>
    </div>
    <button
      type="button"
      class="cover-card"
      :disabled="!current"
      :aria-label="$t('预览封面')"
      @click="emit('preview')"
    >
      <img
        v-if="current && listImageUrl(current)"
        :src="listImageUrl(current)"
        :style="{ objectPosition: coverPosition(current, 1.7) }"
        :alt="$t('当前封面')"
      />
      <Images v-else />
    </button>
    <small v-if="!current">{{ $t("上传作品后自动选择封面") }}</small>
    <small v-else-if="picking">{{ $t("请在作品区选择一张封面") }}</small>
    <small v-else-if="manual" class="truncate">{{ current.title }}</small>
    <small v-else>{{ $t("自动取景，仅在画面明显更好时更新") }}</small>
  </section>
</template>
<style scoped>
.cover {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.cover strong {
  font-size: 13px;
  font-weight: 500;
}
.cover-card {
  display: grid;
  place-items: center;
  aspect-ratio: 1.7;
  overflow: hidden;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--muted);
  cursor: zoom-in;
  width: 100%;
  min-width: 0;
}
.cover-card img {
  width: 100%;
  height: 100%;
  min-height: 0;
  object-fit: cover;
}
.cover small {
  font-size: 12px;
}
@media (max-width: 850px) {
  .cover {
    grid-template-columns: 80px 1fr;
    align-items: center;
    gap: 4px 12px;
  }
  .cover .row {
    justify-content: start;
    flex-wrap: wrap;
  }
  .cover-card {
    grid-column: 1;
    grid-row: 1/3;
    aspect-ratio: 1;
  }
  .cover small {
    grid-column: 2;
  }
  .switch button {
    padding: 6px;
  }
  .cover strong {
    display: none;
  }
}
</style>
