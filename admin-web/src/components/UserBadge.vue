<template>
  <span class="inline-flex items-center gap-1.5 align-middle">
    <img
      v-if="avatarSrc"
      :src="avatarSrc"
      class="h-6 w-6 shrink-0 rounded-full object-cover"
      alt=""
      @error="onThumbError($event, entry?.avatar_url)"
    >
    <span
      v-else
      class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-(--brand) text-xs font-semibold text-white"
    >{{ initial }}</span>
    <span class="whitespace-nowrap text-foreground">{{ name }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { userOf, userName } from '../teams/users';
import { thumbSrc, onThumbError } from '../utils/url';

// 全局「头像+姓名」展示（后台 UI 收口 ）：替换裸 openid 显示。
// 头像缺失时用姓名首字圆形占位；姓名缺失回退截断 openid。
//  统一用 resolveAssetUrl 处理 avatar_url（新链路 /uploads/）。
//  头像为 24px 小图 → 走 sm 档缩略图（thumbSrc 内部仍是 resolveAssetUrl）。
const props = withDefaults(defineProps<{ userId?: string | number | null }>(), { userId: '' });
// 后端 int 主键可能以 Number 传入（见 teams/users.ts 注释），此处统一转 string。
const id = computed(() => (props.userId == null ? '' : String(props.userId)));
const entry = computed(() => userOf(id.value));
const name = computed(() => userName(id.value));
const avatarSrc = computed(() => {
  const e = entry.value;
  return thumbSrc(e?.avatar_url || '', 'sm');
});
const initial = computed(() => {
  const n = name.value.trim();
  if (n && n !== id.value) return Array.from(n)[0] || '?';
  return (id.value || '?').slice(0, 1).toUpperCase();
});
</script>
