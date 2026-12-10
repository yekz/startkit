<template>
  <span
    class="cursor-pointer whitespace-nowrap border-b border-dashed border-border"
    :title="'点击切换：' + (expanded ? fmtRelative(time || '') : fmtFull(time || ''))"
    @click.stop="expanded = !expanded"
  >{{ expanded ? fmtFull(time || '') : fmtRelative(time || '') }}</span>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { fmtRelative, fmtFull } from '../utils/time';

// 全局时间人性化显示（后台 UI 收口）：
// 默认显示相对时间（刚刚 / N 分钟前 / N 小时前 / 昨天 / 日期），点击切换原始完整时间。
withDefaults(defineProps<{ time?: string | null }>(), { time: '' });
const expanded = ref(false);
</script>
