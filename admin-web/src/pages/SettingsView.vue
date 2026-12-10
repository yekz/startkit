<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader title="设置" />

    <Tabs
      :model-value="tab"
      @update:model-value="tab = String($event)"
    >
      <TabsList class="flex-wrap">
        <TabsTrigger value="config">
          系统配置
        </TabsTrigger>
        <TabsTrigger value="theme">
          主题
        </TabsTrigger>
        <TabsTrigger value="backup">
          备份与恢复
        </TabsTrigger>
        <TabsTrigger value="audit">
          审计日志
        </TabsTrigger>
        <TabsTrigger
          v-if="can('backup.manage')"
          value="users"
        >
          用户列表
        </TabsTrigger>
        <TabsTrigger
          v-if="can('backup.manage')"
          value="error-log"
        >
          错误日志
        </TabsTrigger>
        <!-- ：通知通道由侧栏独立菜单合入设置（旧直链 /notify-channels 重定向到本 tab） -->
        <TabsTrigger value="notify">
          通知通道
        </TabsTrigger>
      </TabsList>

      <TabsContent value="config">
        <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-3 flex items-center justify-between">
            <div>
              <div class="font-semibold">
                系统配置中心
              </div>
              <div class="mt-1 text-xs text-muted-foreground">
                共 {{ configs.length }} 项 · {{ tenantScopedCount }} 项租户级可覆盖 · {{ tenantOverriddenCount }} 项本店已覆盖 ·
                {{ configEditingCount }} 项平台值非默认 ·
                <span class="font-mono text-[11px]">canon.d/config.yaml</span> 为单一权威源
              </div>
            </div>
            <div class="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                :disabled="configLoading"
                @click="loadConfigs"
              >
                刷新
              </Button>
            </div>
          </div>

          <div
            v-if="configLoading"
            class="py-8 text-center text-sm text-muted-foreground"
          >
            <Spinner class="mx-auto" />
          </div>
          <div
            v-else-if="!configs.length"
            class="py-8 text-center text-sm text-muted-foreground"
          >
            暂无配置
          </div>

          <div
            v-else
            class="space-y-4"
          >
            <div
              v-for="(group, cat) in configsByCategoryComputed"
              :key="cat"
              :data-cat="cat"
              class="rounded-lg border transition-shadow"
              :class="highlightCat === cat ? 'ring-2 ring-primary/60' : ''"
            >
              <div class="border-b bg-muted/40 px-3 py-2 text-sm font-medium">
                {{ configCategories[cat] || cat }}
                <span class="ml-2 text-xs text-muted-foreground">
                  （{{ group.length }} 项 · {{ group.filter(c => c.is_custom).length }} 覆盖）
                </span>
              </div>
              <div class="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead class="w-48 font-mono text-xs">
                        Key
                      </TableHead>
                      <TableHead class="w-1/3">
                        说明
                      </TableHead>
                      <TableHead>值</TableHead>
                      <TableHead class="w-40 text-right">
                        操作
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow
                      v-for="cfg in group"
                      :key="cfg.key"
                    >
                      <TableCell class="align-top">
                        <div class="font-mono text-xs font-medium">
                          {{ cfg.key }}
                        </div>
                        <div class="mt-1 flex items-center gap-1 flex-wrap">
                          <span
                            v-if="cfg.is_sensitive"
                            class="rounded bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning"
                          >🔒敏感</span>
                          <span
                            class="rounded px-1.5 py-0.5 text-[10px]"
                            :class="cfg.scope === 'tenant'
                              ? 'bg-blue-500/15 text-blue-600'
                              : 'bg-muted text-muted-foreground'"
                          >{{ cfg.scope === 'tenant' ? '租户级' : '平台级' }}</span>
                          <span
                            v-if="cfg.source === 'tenant'"
                            class="rounded bg-green-500/15 px-1.5 py-0.5 text-[10px] text-green-600"
                          >🟢租户覆盖</span>
                          <span
                            v-else-if="cfg.source === 'db'"
                            class="rounded bg-green-500/15 px-1.5 py-0.5 text-[10px] text-green-600"
                          >🟢DB覆盖</span>
                          <span
                            v-else-if="cfg.source === 'env'"
                            class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600"
                          >🟡环境变量</span>
                          <span
                            v-else
                            class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                          >⚪默认</span>
                          <span
                            v-if="cfg.scope === 'tenant' && !cfg.tenant_overridden"
                            class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                          >继承平台值</span>
                        </div>
                      </TableCell>
                      <TableCell
                        class="align-top text-xs text-muted-foreground break-words"
                        style="word-break: break-word; white-space: normal;"
                      >
                        {{ cfg.description }}
                      </TableCell>
                      <TableCell class="align-top">
                        <!-- string -->
                        <Input
                          v-if="cfg.type === 'string'"
                          :model-value="String(configEdits[cfg.key] ?? '')"
                          class="font-mono"
                          :placeholder="formatDefault(cfg.default)"
                          @update:model-value="(v: string | number) => (configEdits[cfg.key] = v)"
                        />
                        <!-- number：上下限/步长来自 canon 约束（后端 configList 透传），前端禁写第二份范围字面量 -->
                        <div
                          v-else-if="cfg.type === 'number'"
                          class="grid gap-0.5"
                        >
                          <Input
                            :model-value="editValue(cfg.key)"
                            type="number"
                            :min="cfg.min"
                            :max="cfg.max"
                            :step="cfg.multiple_of"
                            class="w-40 font-mono"
                            :placeholder="String(cfg.default)"
                            @update:model-value="(v: string | number) => (configEdits[cfg.key] = toNum(v))"
                          />
                          <span
                            v-if="configConstraintHint(cfg)"
                            class="font-mono text-[10px] text-muted-foreground"
                          >{{ configConstraintHint(cfg) }}</span>
                        </div>
                        <!-- boolean -->
                        <div
                          v-else-if="cfg.type === 'boolean'"
                          class="py-1"
                        >
                          <Switch
                            :model-value="!!configEdits[cfg.key]"
                            @update:model-value="(v: boolean) => (configEdits[cfg.key] = v)"
                          />
                        </div>
                        <!-- json -->
                        <Textarea
                          v-else-if="cfg.type === 'json'"
                          :model-value="String(configEdits[cfg.key] ?? '')"
                          rows="2"
                          class="font-mono"
                          :placeholder="formatDefault(cfg.default)"
                          @update:model-value="(v: string | number) => (configEdits[cfg.key] = v)"
                        />
                      </TableCell>
                      <TableCell class="text-right align-top">
                        <div class="flex justify-end gap-1">
                          <Button
                            size="sm"
                            :disabled="!configChanged(cfg) || configSaving === cfg.key"
                            @click="saveConfig(cfg)"
                          >
                            {{ configSaving === cfg.key ? '保存中…' : '保存' }}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            :disabled="configSaving === cfg.key"
                            @click="resetConfig(cfg)"
                          >
                            {{ cfg.scope === 'tenant' && cfg.tenant_overridden ? '恢复继承' : '重置' }}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        </div>
      </TabsContent>

      <TabsContent value="theme">
        <!-- 主题配置器：风格/色板/基础色/深浅/字体/圆角/菜单风格，切换即生效 + 自动保存到当前账号（per-user） -->
        <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-2 font-semibold">
            风格
          </div>
          <div class="mb-1 text-xs text-muted-foreground">
            8 种视觉观感（组件结构统一，风格差异经 CSS 覆盖层实现）；选择即生效并自动保存
          </div>
          <div class="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <button
              v-for="st in STYLES"
              :key="st.name"
              type="button"
              class="rounded-(--style-card-radius) border px-2 py-2 text-left text-xs transition-colors"
              :class="themePref.style === st.name
                ? 'border-foreground bg-foreground/5 font-medium'
                : 'border-border hover:bg-muted'"
              @click="onStyleChange(st.name)"
            >
              <span class="block truncate">{{ st.label }}</span>
            </button>
          </div>
        </div>

        <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-2 font-semibold">
            主题色板
          </div>
          <div class="mb-1 text-xs text-muted-foreground">
            选择即生效并自动保存（仅当前账号生效）
          </div>
          <div class="grid grid-cols-6 gap-1.5 sm:grid-cols-8 md:grid-cols-12">
            <button
              v-for="t in THEMES"
              :key="t.name"
              type="button"
              class="flex h-(--ctl-lg) items-center justify-center rounded-(--style-card-radius) text-[10px] font-medium transition-colors"
              :class="themePref.theme === t.name ? 'ring-2 ring-border ring-offset-1' : 'hover:opacity-80'"
              :style="{ background: t.color, color: themePref.theme === t.name ? 'var(--background)' : 'rgba(0,0,0,0.55)' }"
              :title="t.label"
              @click="onThemeChange(t.name)"
            >
              {{ themePref.theme === t.name ? '✓' : '' }}
            </button>
          </div>
        </div>

        <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-2 font-semibold">
            基础色（中性色系）
          </div>
          <div class="mb-1 text-xs text-muted-foreground">
            决定背景/边框/卡片等中性色基调
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              v-for="ba in BASES"
              :key="ba.name"
              type="button"
              class="flex h-(--ctl-lg) items-center gap-1.5 rounded-(--style-card-radius) border px-2 text-xs transition-colors"
              :class="themePref.baseColor === ba.name
                ? 'border-foreground bg-foreground/5 font-medium'
                : 'border-border hover:bg-muted'"
              :title="ba.label"
              @click="onBaseChange(ba.name)"
            >
              <span
                class="inline-block size-3.5 border border-border"
                :style="{ background: ba.color }"
              />
              {{ ba.label }}
            </button>
          </div>
        </div>

        <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-2 font-semibold">
            显示模式
          </div>
          <RadioGroup
            :model-value="themePref.mode"
            class="flex items-center gap-(--gap-lg)"
            @update:model-value="(v: unknown) => onModeChange(String(v) as 'light' | 'dark')"
          >
            <div class="flex items-center gap-(--gap-base)">
              <RadioGroupItem
                id="theme-mode-light"
                value="light"
              />
              <Label for="theme-mode-light">浅色</Label>
            </div>
            <div class="flex items-center gap-(--gap-base)">
              <RadioGroupItem
                id="theme-mode-dark"
                value="dark"
              />
              <Label for="theme-mode-dark">深色</Label>
            </div>
          </RadioGroup>
        </div>

        <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-2 font-semibold">
            字体
          </div>
          <Select
            :model-value="themePref.font"
            @update:model-value="(v: unknown) => onFontChange(v == null ? '' : String(v))"
          >
            <SelectTrigger class="w-[240px]">
              <SelectValue placeholder="选择字体" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="(f, fname) in FONTS"
                :key="fname"
                :value="fname"
              >
                {{ f.label }}
              </SelectItem>
            </SelectContent>
          </Select>
          <div class="mt-2 text-xs text-muted-foreground">
            系统无对应字体时回退系统字体（零外链加载）
          </div>
        </div>

        <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-2 font-semibold">
            圆角
          </div>
          <RadioGroup
            :model-value="themePref.radius"
            class="flex flex-wrap items-center gap-(--gap-lg)"
            @update:model-value="(v: unknown) => onRadiusChange(String(v))"
          >
            <div
              v-for="(r, rname) in RADII"
              :key="rname"
              class="flex items-center gap-(--gap-base)"
            >
              <RadioGroupItem
                :id="'theme-radius-' + rname"
                :value="rname"
              />
              <Label :for="'theme-radius-' + rname">{{ r.label }}</Label>
            </div>
          </RadioGroup>
        </div>

        <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-2 font-semibold">
            菜单风格
          </div>
          <div class="mb-2 flex flex-wrap items-center gap-(--gap-lg)">
            <span class="shrink-0 whitespace-nowrap text-sm text-muted-foreground">菜单底色</span>
            <RadioGroup
              :model-value="themePref.menuColor"
              class="flex items-center gap-(--gap-lg)"
              @update:model-value="(v: unknown) => onMenuColorChange(String(v))"
            >
              <div class="flex items-center gap-(--gap-base) whitespace-nowrap">
                <RadioGroupItem
                  id="menu-color-default"
                  value="default"
                />
                <Label for="menu-color-default">浅色</Label>
              </div>
              <div class="flex items-center gap-(--gap-base) whitespace-nowrap">
                <RadioGroupItem
                  id="menu-color-inverted"
                  value="inverted"
                />
                <Label for="menu-color-inverted">深色反白</Label>
              </div>
            </RadioGroup>
          </div>
          <div class="flex flex-wrap items-center gap-(--gap-lg)">
            <span class="shrink-0 whitespace-nowrap text-sm text-muted-foreground">菜单强调</span>
            <RadioGroup
              :model-value="themePref.menuAccent"
              class="flex items-center gap-(--gap-lg)"
              @update:model-value="(v: unknown) => onMenuAccentChange(String(v))"
            >
              <div class="flex items-center gap-(--gap-base) whitespace-nowrap">
                <RadioGroupItem
                  id="menu-accent-subtle"
                  value="subtle"
                />
                <Label for="menu-accent-subtle">轻</Label>
              </div>
              <div class="flex items-center gap-(--gap-base) whitespace-nowrap">
                <RadioGroupItem
                  id="menu-accent-bold"
                  value="bold"
                />
                <Label for="menu-accent-bold">强</Label>
              </div>
            </RadioGroup>
          </div>
        </div>
      </TabsContent>

      <TabsContent value="backup">
        <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-3 font-semibold">
            备份状态（L2 每日 02:00 / L3 手动导出）
          </div>
          <div class="border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>时间</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead>文件</TableHead>
                  <TableHead>文档数</TableHead>
                  <TableHead>大小(Byte)</TableHead>
                  <TableHead>状态</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow
                  v-for="row in backups"
                  :key="row.id"
                >
                  <TableCell class="whitespace-nowrap">
                    <RelativeTime :time="row.created_at" />
                  </TableCell>
                  <TableCell>{{ dictText(BACKUP_TYPE_MAP, row.type) }}</TableCell>
                  <TableCell class="font-mono">
                    {{ row.file }}
                  </TableCell>
                  <TableCell>{{ row.doc_count }}</TableCell>
                  <TableCell>{{ row.size }}</TableCell>
                  <TableCell>{{ dictText(BACKUP_STATUS_MAP, row.status) }}</TableCell>
                </TableRow>
                <TableRow v-if="!backupLoading && !backups.length">
                  <TableCell
                    colspan="6"
                    class="h-24 text-center text-muted-foreground"
                  >
                    暂无备份记录
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </div>
        <div class="mb-3 flex flex-col gap-(--gap-md) rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-3 font-semibold">
            手动操作
          </div>
          <div class="flex flex-wrap items-center gap-(--gap-base)">
            <Button
              @click="onExport"
            >
              一键导出 JSON（L3）
            </Button>
            <Button
              variant="outline"
              class="text-warning"
              @click="onImportClick"
            >
              导入恢复（恢复前自动再备份）
            </Button>
          </div>
          <div
            v-if="exportResult"
            class="text-success"
          >
            {{ exportResult }}
          </div>
          <div
            v-if="importResult"
            class="text-success"
          >
            {{ importResult }}
          </div>
        </div>
        <Textarea
          v-model="importText"
          class="h-[140px] font-mono"
          placeholder="粘贴 admin.exportAll 导出的 JSON 后点击导入恢复"
        />
      </TabsContent>

      <TabsContent value="audit">
        <div class="rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <AuditView :embedded="true" />
        </div>
      </TabsContent>

      <TabsContent
        v-if="can('backup.manage')"
        value="users"
      >
        <div class="rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-2 font-semibold">
            全部用户（含未设置头像昵称者，供审计）
          </div>
          <div class="mb-3 text-xs text-muted-foreground">
            共 {{ usersTotal }} 人 · 按创建时间正序
          </div>
          <div class="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>ID</TableHead>
                  <TableHead>昵称</TableHead>
                  <TableHead>显示名</TableHead>
                  <TableHead>头像</TableHead>
                  <TableHead>openid</TableHead>
                  <TableHead>手机号</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>资料完整</TableHead>
                  <TableHead>绑定码</TableHead>
                  <TableHead>主店</TableHead>
                  <TableHead>成员店数</TableHead>
                  <TableHead>最后登录</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow
                  v-for="u in users"
                  :key="u.id"
                >
                  <TableCell class="font-mono">
                    {{ u.id }}
                  </TableCell>
                  <TableCell>
                    <span :class="!u.profile_complete ? 'text-warning' : ''">
                      {{ u.nickname || '—' }}{{ !u.profile_complete ? '（未设置）' : '' }}
                    </span>
                  </TableCell>
                  <TableCell>{{ u.display_name || '—' }}</TableCell>
                  <TableCell>
                    <img
                      v-if="u.avatar_url"
                      :src="thumbSrc(u.avatar_url, 'sm')"
                      class="size-7 rounded-full border border-border object-cover"
                      alt="avatar"
                      @error="onThumbError($event, u.avatar_url)"
                    >
                    <span
                      v-else
                      class="text-muted-foreground"
                    >无</span>
                  </TableCell>
                  <TableCell class="max-w-28 truncate font-mono text-xs">
                    {{ u.openid || '—' }}
                  </TableCell>
                  <TableCell>{{ u.phone || '—' }}</TableCell>
                  <TableCell>{{ u.status }}</TableCell>
                  <TableCell>
                    <span
                      class="rounded px-1.5 py-0.5 text-xs"
                      :class="u.profile_complete ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning'"
                    >{{ u.profile_complete ? '已设置' : '未设置' }}</span>
                  </TableCell>
                  <TableCell>{{ u.has_bind_code ? '有' : '—' }}</TableCell>
                  <TableCell>{{ u.primary_team_name || '—' }}</TableCell>
                  <TableCell>{{ u.member_team_count }}</TableCell>
                  <TableCell class="whitespace-nowrap">
                    <RelativeTime
                      v-if="u.last_login_at"
                      :time="u.last_login_at"
                    />
                    <span
                      v-else
                      class="text-muted-foreground"
                    >—</span>
                  </TableCell>
                </TableRow>
                <TableRow v-if="usersQuery.isLoading.value && !users.length">
                  <TableCell
                    colspan="12"
                    class="h-24 text-center text-muted-foreground"
                  >
                    加载中…
                  </TableCell>
                </TableRow>
                <TableRow v-if="!usersQuery.isLoading.value && !users.length">
                  <TableCell
                    colspan="12"
                    class="h-24 text-center text-muted-foreground"
                  >
                    暂无用户
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </div>
      </TabsContent>

      <TabsContent
        v-if="can('backup.manage')"
        value="error-log"
      >
        <div class="rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <ErrorLogView :embedded="true" />
        </div>
      </TabsContent>

      <TabsContent value="notify">
        <div class="rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <NotifyChannelsView :embedded="true" />
        </div>
      </TabsContent>
    </Tabs>

    <!-- 数据导入确认（声明式 AlertDialog） -->
    <AlertDialog v-model:open="importConfirmOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认导入数据</AlertDialogTitle>
          <AlertDialogDescription>
            导入将覆盖现有数据，且恢复前自动再备份。确定继续？
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction @click="doImport">
            确认导入
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>

<script setup lang="ts">
import { parseJson } from '@/utils/json';
import { stringValue } from '@/utils/string-value';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { useQuery } from '@tanstack/vue-query';
import { post } from '../api/client';
//  权限审计 AUD-P2：can() 收敛到 utils/perm.ts（原三处页面各自重复实现）。
import { can } from '../utils/perm';
import { qk } from '../utils/query-key';
import AuditView from './AuditView.vue';
import ErrorLogView from './ErrorLogView.vue';
import NotifyChannelsView from './NotifyChannelsView.vue';

import type { BackupLogInfo } from '../api/types';
import { dictText, BACKUP_TYPE_MAP, BACKUP_STATUS_MAP } from '../utils/dict';
import { thumbSrc, onThumbError } from '../utils/url';
import RelativeTime from '../components/RelativeTime.vue';
import PageHeader from '../components/PageHeader.vue';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { toast } from 'vue-sonner';
import { themePref, saveTheme } from '../teams/theme';
import { THEMES, BASES, FONTS, RADII, STYLES } from '../theme/presets';
import { useQueryTab } from '../utils/query-tab';

// tab ↔ URL 双向锚点（?tab=theme 直达主题配置，切 tab 写回 URL，刷新停留原 tab）
const VALID_TABS = ['config', 'theme', 'backup', 'audit', 'users', 'error-log', 'notify'] as const;
const tab = useQueryTab({ valid: VALID_TABS, default: 'config' });
const route = useRoute();

// ---- 系统配置中心 ----
// （铁律 2.6 SSOT 收归：一个领域一个权威源，前端不再持有第二份分类表）。
const configCategories = ref<Record<string, string>>({});
interface ConfigItem {
  key: string; default: unknown; current: unknown; type: string;
  description: string; category: string; is_custom: boolean;
  is_sensitive?: boolean; source?: 'tenant' | 'db' | 'env' | 'default';
  /** 覆盖层级（canon 声明）：platform = 平台级单一值；tenant = 租户可覆盖 */
  scope?: 'platform' | 'tenant';
  /** 平台层生效值（租户级键「继承值」提示用） */
  platform_value?: unknown;
  /** 本租户覆盖值；未覆盖为 null */
  tenant_value?: unknown;
  tenant_overridden?: boolean;
  /** 数值域约束（canon 声明；仅 type=number 可能有） */
  min?: number; max?: number; multiple_of?: number;
}
const configs = ref<ConfigItem[]>([]);
const configLoading = ref(false);
const configSaving = ref<string | null>(null);
const configEdits = ref<Record<string, unknown>>({});

/**
 * 数值型配置项的取值桥：复刻 Vue `v-model.number` 的 looseToNumber 语义
 * （parseFloat 失败即保留原值，空串仍回空串、不落 0）。Input 组件的 v-model
 * 不处理 `.number` 修饰符，故在页面侧显式承接（见视觉规范 §3.5、方案档 §5.3）。
 */
function toNum(v: string | number): string | number {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isNaN(n) ? n : v;
}

/**
 * 数值项编辑值的显示口径：configEdits 是 unknown 记录，此处收窄成 Input 的 modelValue 可消费形态。
 * 收窄必须在脚本侧完成——模板表达式里写联合类型会被 Vue 编译器当成已废弃的过滤器语法（`|`）。
 */
function editValue(key: string): string | number | undefined {
  const v = configEdits.value[key];
  return typeof v === 'string' || typeof v === 'number' ? v : undefined;
}

const configEditingCount = ref(0);
const tenantScopedCount = computed(() => configs.value.filter(c => c.scope === 'tenant').length);
/** 本店已覆盖的租户级键数（恢复继承后归零；平台值非默认另计） */
const tenantOverriddenCount = computed(() => configs.value.filter(c => c.tenant_overridden).length);

/** 按 category 分组 */
function configsByCategory(): Record<string, ConfigItem[]> {
  const groups = new Map<string, ConfigItem[]>();
  for (const c of configs.value as ConfigItem[]) {
    const group = groups.get(c.category);
    if (group) group.push(c);
    else groups.set(c.category, [c]);
  }
  return Object.fromEntries(groups);
}

const configsByCategoryComputed = computed(() => configsByCategory());

function formatDefault(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  return JSON.stringify(v);
}

/** 数值约束提示（文案与后端 configSet 校验同源：都只读 canon 的 min/max/multiple_of） */
function configConstraintHint(cfg: ConfigItem): string {
  const parts: string[] = [];
  if (cfg.min !== undefined && cfg.max !== undefined) parts.push(`${cfg.min} ~ ${cfg.max}`);
  else if (cfg.min !== undefined) parts.push(`≥ ${cfg.min}`);
  else if (cfg.max !== undefined) parts.push(`≤ ${cfg.max}`);
  if (cfg.multiple_of) parts.push(`${cfg.multiple_of} 的整数倍`);
  return parts.join(' · ');
}

// 深链锚点：?tab=config&cat=<分类> 定位到对应分组——
// 分类集合来自 canon（后端返回），故不做白名单校验：命中即滚动 + 短暂高亮，未命中静默忽略。
const highlightCat = ref<string | null>(null);
// 高亮定时器句柄：组件卸载后必须清理，否则会在已卸载实例上写响应式状态
let highlightTimer: ReturnType<typeof setTimeout> | null = null;
async function focusCategoryFromQuery(): Promise<void> {
  const cat = typeof route.query.cat === 'string' ? route.query.cat : '';
  if (!cat || !configsByCategoryComputed.value[cat]) return;
  highlightCat.value = cat;
  await nextTick();
  document.querySelector(`[data-cat="${CSS.escape(cat)}"]`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  highlightTimer = setTimeout(() => { highlightCat.value = null; }, 2400);
}

function configChanged(cfg: ConfigItem): boolean {
  const edit = configEdits.value[cfg.key];
  if (edit === undefined) return false;
  if (cfg.type === 'boolean') return !!edit !== !!cfg.current;
  if (cfg.type === 'number') return Number(edit) !== Number(cfg.current);
  return stringValue(edit) !== String(cfg.current);
}

async function loadConfigs(): Promise<void> {
  configLoading.value = true;
  try {
    const r = await post<{ configs: ConfigItem[]; categories?: Record<string, string> }>('admin.configList', {});
    configs.value = r.configs;
    if (r.categories) configCategories.value = r.categories;
    // 初始化编辑状态：json 类型 stringify 方便 textarea 编辑
    configEdits.value = {};
    for (const c of configs.value) {
      configEdits.value[c.key] = c.type === 'json' ? JSON.stringify(c.current, null, 2) : c.current;
    }
    configEditingCount.value = configs.value.filter(c => c.is_custom).length;
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '加载配置失败');
  } finally {
    configLoading.value = false;
  }
}

async function saveConfig(cfg: ConfigItem): Promise<void> {
  configSaving.value = cfg.key;
  try {
    let valueStr: string;
    const edit = configEdits.value[cfg.key];
    if (cfg.type === 'json') {
      JSON.parse(String(edit)); // 校验 JSON
      valueStr = String(edit);
    } else if (cfg.type === 'number') {
      const n = Number(edit);
      if (!Number.isFinite(n)) throw new Error('必须是数字');
      // 前端预校验（口径与后端 configSet 一致，均只读 canon 约束；后端仍是权威）
      const outOfRange = (cfg.min !== undefined && n < cfg.min)
        || (cfg.max !== undefined && n > cfg.max)
        || (!!cfg.multiple_of && Math.abs(n / cfg.multiple_of - Math.round(n / cfg.multiple_of)) > 1e-9);
      if (outOfRange) throw new Error(`取值须满足 ${configConstraintHint(cfg)}`);
      valueStr = String(n);
    } else if (cfg.type === 'boolean') {
      valueStr = edit ? 'true' : 'false';
    } else {
      valueStr = String(edit);
    }
    await post('admin.configUpdate', { key: cfg.key, value: valueStr });
    toast.success(`已保存 ${cfg.key}`);
    await loadConfigs(); // 刷新
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '保存失败');
  } finally {
    configSaving.value = null;
  }
}

async function resetConfig(cfg: ConfigItem): Promise<void> {
  configSaving.value = cfg.key;
  try {
    await post('admin.configDelete', { key: cfg.key });
    toast.success(`${cfg.key} 已重置为默认值`);
    await loadConfigs();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '重置失败');
  } finally {
    configSaving.value = null;
  }
}

// ---- 主题配置器：切换即生效（applyTheme 内部调用）+ 自动保存（per-user 后端） ----
function onStyleChange(name: string): void {
  themePref.style = name;
  void saveTheme();
}
function onThemeChange(name: string): void {
  themePref.theme = name;
  void saveTheme();
}
function onBaseChange(name: string): void {
  themePref.baseColor = name;
  void saveTheme();
}
function onModeChange(mode: 'light' | 'dark'): void {
  themePref.mode = mode;
  void saveTheme();
}
function onFontChange(font: string): void {
  if (!font) return;
  themePref.font = font;
  void saveTheme();
}
function onRadiusChange(radius: string): void {
  themePref.radius = radius;
  void saveTheme();
}
function onMenuColorChange(menuColor: string): void {
  themePref.menuColor = menuColor;
  void saveTheme();
}
function onMenuAccentChange(menuAccent: string): void {
  themePref.menuAccent = menuAccent;
  void saveTheme();
}

const backups = ref<BackupLogInfo[]>([]);
const backupLoading = ref(false);
const exportResult = ref('');
const importResult = ref('');
const importText = ref('');

async function loadBackups(): Promise<void> {
  backupLoading.value = true;
  try {
    const r = await post<{ backups: BackupLogInfo[] }>('admin.backupList', { page: 1, page_size: 20 });
    backups.value = r.backups;
  } catch (e) {
    console.warn(e);
    backups.value = [];
  } finally {
    backupLoading.value = false;
  }
}

// ---- 用户列表 ----
interface AdminUserRow {
  id: number;
  openid: string;
  nickname: string;
  display_name: string;
  avatar_url: string;
  phone: string;
  status: string;
  primary_team_id: number | null;
  primary_team_name: string;
  member_team_count: number;
  created_at: string;
  last_login_at: string;
  profile_complete: boolean;
  has_bind_code: boolean;
}
const usersQuery = useQuery({
  queryKey: qk('admin.userList'),
  queryFn: async () => post<{ users: AdminUserRow[]; total: number }>('admin.userList', { page: 1, page_size: 200 }),
  throwOnError: false,
});
const users = computed<AdminUserRow[]>(() => usersQuery.data.value?.users || []);
const usersTotal = computed(() => usersQuery.data.value?.total ?? users.value.length);

async function onExport(): Promise<void> {
  try {
    const r = await post<{ collections: Record<string, unknown[]>; generated_at: string }>('admin.exportAll', {});
    exportResult.value = `已导出 ${Object.keys(r.collections).length} 个集合，生成时间 ${r.generated_at}`;
    importText.value = JSON.stringify(r, null, 2);
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  }
}

const importConfirmOpen = ref(false);
function onImportClick(): void {
  if (!importText.value.trim()) {
    toast.error('请先粘贴导出的 JSON');
    return;
  }
  importConfirmOpen.value = true;
}
async function doImport(): Promise<void> {
  importConfirmOpen.value = false;
  try {
    const payload = parseJson<Record<string, unknown>>(importText.value, {});
    const data = payload.collections ? payload : { collections: payload };
    const r = await post<{ ok: boolean; counts: Record<string, number> }>('admin.importData', data);
    importResult.value = `导入成功：${Object.entries(r.counts).map(([k, v]) => `${k}=${v}`).join(', ')}`;
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  }
}

onBeforeUnmount(() => { if (highlightTimer) clearTimeout(highlightTimer); });

onMounted(() => {
  void loadBackups();
  void loadConfigs().then(() => focusCategoryFromQuery());
});
</script>
