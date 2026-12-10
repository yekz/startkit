<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="组件与模板演示"
      subtitle="开发底座范本：后台页骨架、表格、表单控件、状态徽章与弹窗的现行用法示例。新增功能模块时照此页起手。"
    >
      <template #action>
        <Button
          as="a"
          variant="outline"
          size="sm"
          :href="componentDemoHref"
          target="_blank"
          rel="noopener noreferrer"
        >
          小程序组件 Demo ↗
        </Button>
      </template>
    </PageHeader>

    <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
      <div class="mb-2 font-semibold">
        ① 页面骨架
      </div>
      <div class="text-xs text-muted-foreground">
        本页即骨架示例：PageHeader（标题＋action 槽）→ 卡片区（border bg-card p-(--card-p)）→ 表格或表单区。
        间距一律走 token（p-(--page-p) / gap-(--gap-md) / p-(--card-p)），禁裸 px/rpx。
      </div>
    </div>

    <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
      <div class="mb-2 font-semibold">
        ② 表格
      </div>
      <div class="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>字段</TableHead>
              <TableHead>说明</TableHead>
              <TableHead class="text-right">
                示例值
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow
              v-for="row in demoRows"
              :key="row.key"
            >
              <TableCell class="font-mono text-xs">
                {{ row.key }}
              </TableCell>
              <TableCell class="text-xs text-muted-foreground">
                {{ row.desc }}
              </TableCell>
              <TableCell class="text-right text-xs">
                {{ row.value }}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </div>

    <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
      <div class="mb-2 font-semibold">
        ③ 表单控件
      </div>
      <div class="grid gap-(--gap-md) sm:grid-cols-2">
        <div>
          <Label for="demo-input">文本输入</Label>
          <Input
            id="demo-input"
            v-model="demoText"
            placeholder="输入后按钮可点"
          />
        </div>
        <div>
          <Label for="demo-select">下拉选择</Label>
          <Select v-model="demoChoice">
            <SelectTrigger id="demo-select">
              <SelectValue placeholder="选择一项" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="o in demoOptions"
                :key="o.value"
                :value="o.value"
              >
                {{ o.label }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="flex items-center gap-(--gap-base)">
          <Switch
            id="demo-switch"
            v-model="demoFlag"
          />
          <Label for="demo-switch">布尔开关（{{ demoFlag ? '开' : '关' }}）</Label>
        </div>
        <div class="flex items-end">
          <Button
            :disabled="!demoText.trim()"
            @click="onSubmit"
          >
            提交（空输入时禁用）
          </Button>
        </div>
      </div>
    </div>

    <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
      <div class="mb-2 font-semibold">
        ④ 状态徽章
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <Badge>默认</Badge>
        <Badge variant="secondary">
          次要
        </Badge>
        <Badge variant="outline">
          描边
        </Badge>
        <Badge variant="destructive">
          危险
        </Badge>
      </div>
      <div class="mt-2 text-xs text-muted-foreground">
        状态色一律走 dictText(MAP, value) 由后端枚举渲染，禁在前端写第二份中文映射。
      </div>
    </div>

    <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
      <div class="mb-2 font-semibold">
        ⑤ 弹窗
      </div>
      <Button
        variant="outline"
        @click="dialogOpen = true"
      >
        打开声明式弹窗
      </Button>
      <div class="mt-2 text-xs text-muted-foreground">
        弹窗用 AlertDialog（确认类）/ Dialog（表单类），禁 window.confirm。
      </div>
    </div>

    <div class="rounded-(--style-card-radius) border bg-card p-(--card-p)">
      <div class="mb-2 font-semibold">
        ⑥ 当前提交值（回显）
      </div>
      <pre class="rounded bg-muted p-2 text-xs">{{ submitted }}</pre>
    </div>

    <AlertDialog v-model:open="dialogOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>示例确认</AlertDialogTitle>
          <AlertDialogDescription>
            这是声明式弹窗的最小用法；确认后回显到⑥区。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction @click="onDialogConfirm">
            确认
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';

/**
 * 小程序组件 demo（独立 HTML 稿）：源在 docs/design/小程序端/component-demo-v3.1.html，
 * 由 python scripts/gen_component_demo.py 生成，经 vite 插件 component-demo-static 桥接：
 * dev 直读源文件（改完重跑生成器即可见，不复制副本），build 时复制进 dist。
 */
const componentDemoHref = '/component-demo-v3.1.html';

/** 表格示例行（纯展示，非业务数据；新增功能模块时替换为真实查询结果） */
const demoRows = [
  { key: 'id', desc: '主键，整型自增', value: '1' },
  { key: 'name', desc: '展示名，走 dictText 或后端已译字段', value: '示例' },
  { key: 'created_at', desc: '东八区 datetime 串，用 RelativeTime 渲染', value: '2026-11-04 12:00' },
];

const demoOptions = [
  { label: '选项甲', value: 'a' },
  { label: '选项乙', value: 'b' },
  { label: '选项丙', value: 'c' },
];

const demoText = ref('');
const demoChoice = ref('');
const demoFlag = ref(false);
const dialogOpen = ref(false);
const submitted = ref('（尚未提交）');

const choiceLabel = computed(() => {
  const hit = demoOptions.find(o => o.value === demoChoice.value);
  return hit ? hit.label : '(未选)';
});

function onSubmit(): void {
  submitted.value = JSON.stringify(
    { text: demoText.value, choice: choiceLabel.value, flag: demoFlag.value },
    null,
    2,
  );
}

function onDialogConfirm(): void {
  dialogOpen.value = false;
  submitted.value = '弹窗已确认';
}
</script>
