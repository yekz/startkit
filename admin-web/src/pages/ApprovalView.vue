<template>
  <div class="flex h-full gap-0">
    <!-- 左侧：列表 -->
    <!-- bg-card 内容主题底色：禁用 bg-sidebar——深色菜单(inverted)下 sidebar 变量切深而内容仍浅色，白条/暗字错配 -->
    <aside class="flex w-[360px] shrink-0 flex-col border-r bg-card">
      <!-- 顶部筛选区 -->
      <div class="border-b p-3">
        <PageHeader
          title="审批中心"
          class="!mb-2 !p-0"
        >
          <template #badge>
            <Badge
              v-if="badges.approval > 0"
              variant="destructive"
              class="min-w-[18px] justify-center rounded-full px-1.5 text-[11px] font-medium"
            >
              {{ badges.approval }}
            </Badge>
          </template>
        </PageHeader>

        <!-- 类型 tab：候选单源＝approval.registry（注册表驱动；空集时整条不渲染，列表区给空态） -->
        <Tabs
          v-if="kindList.length"
          :model-value="kindTab"
          @update:model-value="(v: unknown) => { kindTab = String(v); }"
        >
          <TabsList
            size="sm"
            class="w-full"
            :style="`grid-template-columns: repeat(${kindList.length + 1}, minmax(0, 1fr))`"
          >
            <TabsTrigger value="all">
              全部
            </TabsTrigger>
            <TabsTrigger
              v-for="k in kindList"
              :key="k.kind"
              :value="k.kind"
            >
              {{ k.label }}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <!-- 范围切换 -->
        <RadioGroup
          :model-value="scopeTab"
          class="mt-2 flex flex-wrap items-center gap-2"
          @update:model-value="(v: unknown) => { scopeTab = String(v); }"
        >
          <div class="flex items-center gap-1">
            <RadioGroupItem
              id="scope-todo"
              value="todo"
              class="h-3 w-3"
            />
            <Label
              for="scope-todo"
              class="text-xs"
            >待我审批{{ counts.todo ? ` (${counts.todo})` : '' }}</Label>
          </div>
          <div class="flex items-center gap-1">
            <RadioGroupItem
              id="scope-all"
              value="all"
              class="h-3 w-3"
            />
            <Label
              for="scope-all"
              class="text-xs"
            >全店{{ counts.all ? ` (${counts.all})` : '' }}</Label>
          </div>
          <div class="flex items-center gap-1">
            <RadioGroupItem
              id="scope-initiated"
              value="initiated"
              class="h-3 w-3"
            />
            <Label
              for="scope-initiated"
              class="text-xs"
            >我发起的{{ counts.initiated ? ` (${counts.initiated})` : '' }}</Label>
          </div>
        </RadioGroup>
      </div>

      <!-- 批量审批工具条（P1-2）：仅「待我审批」且已勾选时显示 -->
      <div
        v-if="scopeTab === 'todo' && selItems.length"
        class="flex items-center gap-2 border-b px-3 py-2 text-xs"
      >
        <span class="text-muted-foreground">已选 {{ selItems.length }} 项</span>
        <Button
          variant="outline"
          size="sm"
          @click="batchApprove"
        >
          批量通过
        </Button>
        <Button
          variant="outline"
          size="sm"
          class="text-destructive"
          @click="openBatchReject"
        >
          批量驳回
        </Button>
        <Button
          variant="ghost"
          size="sm"
          @click="selKeys.clear(); selKeys = new Set()"
        >
          清空
        </Button>
      </div>

      <!-- 列表 -->
      <div class="flex-1 overflow-y-auto">
        <div
          v-if="registryQuery.isLoading.value"
          class="py-12 text-center text-muted-foreground"
        >
          <AppLoading />
        </div>
        <div
          v-else-if="!kindList.length"
          class="py-12 text-center text-muted-foreground text-sm"
        >
          暂无可审单据类型
        </div>
        <div
          v-else-if="approvalQuery.isLoading.value"
          class="py-12 text-center text-muted-foreground"
        >
          <AppLoading />
        </div>
        <div
          v-else-if="!items.length"
          class="py-12 text-center text-muted-foreground text-sm"
        >
          暂无审批单
        </div>
        <button
          v-for="it in items"
          :key="it.kind + '|' + String(it.id)"
          type="button"
          :class="[
            'flex w-full items-start gap-2 border-b px-3 py-3 text-left transition-colors',
            'hover:bg-accent',
            selected?.kind === it.kind && selected?.id === it.id
              ? 'bg-accent ring-inset ring-2 ring-primary/50'
              : '',
          ]"
          @click="selectItem(it)"
        >
          <!-- 多选：仅「待我审批」pending 项可勾（P1-2） -->
          <span
            v-if="scopeTab === 'todo' && it.status === 'pending'"
            class="mt-0.5 shrink-0"
            @click.stop="toggleSelect(it)"
          >
            <Checkbox
              :checked="selKeys.has(selKey(it))"
              aria-label="选择审批单"
            />
          </span>
          <span class="min-w-0 flex-1">
            <div class="flex items-start justify-between gap-2">
              <Badge
                :variant="kindVariant"
                class="shrink-0 text-[10px]"
              >{{ kindText(it.kind) }}</Badge>
              <div class="flex items-center gap-1 shrink-0">
                <Badge
                  v-if="it.chain_total && it.chain_total > 1 && it.current_node_seq != null"
                  variant="outline"
                  class="text-[10px]"
                >
                  审批中 {{ it.current_node_seq }}/{{ it.chain_total }}
                </Badge>
                <Badge
                  v-else-if="it.chain_total && it.chain_total > 1"
                  variant="outline"
                  class="text-[10px]"
                >
                  {{ it.chain_total }} 节点·已走完
                </Badge>
                <Badge
                  :variant="statusBadgeVariant(it.status || '')"
                  class="text-[10px]"
                >{{ statusText(it.status || '') }}</Badge>
              </div>
            </div>
            <div class="mt-1.5 line-clamp-1 text-sm font-medium">{{ it.title }}</div>
            <div class="mt-0.5 text-xs text-muted-foreground">
              {{ userName(it.member_id == null ? '' : String(it.member_id)) || it.member_name }}
              <TeamChip
                v-if="it.team_name"
                :name="it.team_name"
                size="sm"
              />
            </div>
            <div class="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span
                v-if="it.remind_count"
                class="shrink-0 text-amber-600 dark:text-amber-400"
              >🔔 已催办 {{ it.remind_count }} 次</span>
              <span
                v-else
                class="shrink-0"
              />
              <RelativeTime :time="it.created_at" />
            </div>
          </span>
        </button>
      </div>
    </aside>

    <!-- 右侧：详情 -->
    <main class="flex-1 overflow-y-auto">
      <!-- 空态 -->
      <div
        v-if="!selected"
        class="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground"
      >
        <div class="text-5xl">
          📋
        </div>
        <div
          v-if="!kindList.length"
          class="text-sm"
        >
          暂无可审单据类型
        </div>
        <div
          v-else
          class="text-sm"
        >
          从左侧选择一条审批单查看详情
        </div>
      </div>

      <!-- 详情 -->
      <div
        v-else
        class="mx-auto max-w-3xl p-6"
      >
        <!-- 头部 -->
        <div class="mb-5 flex items-start gap-3">
          <Badge
            :variant="kindVariant"
            class="mt-1 shrink-0"
          >
            {{ kindText(selected.kind) }}
          </Badge>
          <div class="min-w-0 flex-1">
            <h1 class="line-clamp-2 text-xl font-semibold leading-tight">
              {{ detail?.header?.title || selected.title }}
            </h1>
            <div class="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Badge
                :variant="statusBadgeVariant(detail?.header?.status || selected.status || '')"
                class="text-[11px]"
              >
                {{ statusText(detail?.header?.status || selected.status || '') }}
              </Badge>
              <TeamChip
                v-if="selected.team_name"
                :name="selected.team_name"
              />
              <RelativeTime :time="selected.created_at" />
            </div>
          </div>
        </div>

        <!-- 基本信息（注册表驱动＝单据无专属字段面：业务字段一律走 header.fields 的 label-value 行） -->
        <section class="mb-5 rounded-(--style-card-radius) border bg-card p-5">
          <h2 class="mb-3 text-sm font-semibold text-foreground">
            基本信息
          </h2>
          <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
            <div>
              <dt class="text-muted-foreground">
                团队
              </dt>
              <dd>
                <TeamChip
                  v-if="selected.team_name"
                  :name="selected.team_name"
                  size="sm"
                /><span v-else>—</span>
              </dd>
            </div>
            <div>
              <dt class="text-muted-foreground">
                发起人
              </dt>
              <dd>{{ detail?.header?.applicantName || userName(selected.member_id == null ? '' : String(selected.member_id)) || selected.member_name || '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted-foreground">
                发起时间
              </dt>
              <dd>{{ formatDateTime(detail?.header?.createdAt ?? selected.created_at) }}</dd>
            </div>
          </dl>
          <template v-if="detail?.header?.fields?.length">
            <Separator class="my-4" />
            <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
              <div
                v-for="f in detail.header.fields"
                :key="f.label"
                class="min-w-0"
              >
                <dt class="text-muted-foreground">
                  {{ f.label }}
                </dt>
                <dd class="whitespace-pre-wrap">
                  {{ f.value || '—' }}
                </dd>
              </div>
            </dl>
          </template>
        </section>

        <!-- 审批附加表单（FormSubmission 动态表单回查；out 单键 formContent） -->
        <section
          v-if="detail?.formContent && Object.keys(detail.formContent).length > 0"
          class="mb-5 rounded-(--style-card-radius) border bg-card p-5"
        >
          <h2 class="mb-3 text-sm font-semibold text-foreground">
            审批附加表单
          </h2>
          <dl class="divide-y">
            <div
              v-for="(val, key) in detail.formContent"
              :key="String(key)"
              class="flex gap-4 py-2 text-sm"
            >
              <dt class="shrink-0 w-24 text-muted-foreground">
                {{ formFieldLabel(String(key)) }}
              </dt>
              <dd class="min-w-0 flex-1 whitespace-pre-wrap text-foreground">
                <!-- 表单拍照字段＝整组元素都是上传引用时渲染成图，其余形态走下面的文本分支 -->
                <div
                  v-if="formImageRefs(val).length > 0"
                  class="flex flex-wrap gap-2"
                >
                  <img
                    v-for="(u, i) in formImageRefs(val)"
                    :key="u"
                    :src="thumbSrc(u, 'sm')"
                    :alt="`表单图片 ${i + 1}`"
                    class="h-20 w-20 cursor-pointer rounded-md border border-border object-cover hover:opacity-80"
                    @error="onThumbError($event, u)"
                    @click="previewAttachment(u)"
                  >
                </div>
                <template v-else>
                  {{ val == null || val === '' ? '—' : (typeof val === 'object' ? JSON.stringify(val) : String(val)) }}
                </template>
              </dd>
            </div>
          </dl>
        </section>

        <!-- 审批进度 -->
        <section class="mb-5 rounded-(--style-card-radius) border bg-card p-5">
          <h2 class="mb-4 text-sm font-semibold text-foreground">
            审批进度
          </h2>
          <div
            v-if="steps.length === 0"
            class="py-4 text-center text-sm text-muted-foreground"
          >
            暂无审批记录
          </div>
          <ol
            v-else
            class="relative space-y-4"
          >
            <li
              v-for="(step, idx) in steps"
              :key="idx"
              class="flex gap-3"
            >
              <!-- 节点圆点 + 连接线 -->
              <div class="flex flex-col items-center">
                <div
                  :class="[
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-medium',
                    step.status === 'done' ? 'bg-success text-success-foreground' : '',
                    step.status === 'current' ? 'bg-primary text-primary-foreground ring-4 ring-primary/20' : '',
                    step.status === 'error' ? 'bg-destructive text-destructive-foreground' : '',
                    step.status === 'pending' ? 'bg-muted text-muted-foreground ring-2 ring-border' : '',
                  ]"
                >
                  <Check
                    v-if="step.status === 'done'"
                    class="h-3.5 w-3.5"
                  />
                  <X
                    v-else-if="step.status === 'error'"
                    class="h-3.5 w-3.5"
                  />
                  <span v-else>{{ idx + 1 }}</span>
                </div>
                <div
                  v-if="idx < steps.length - 1"
                  :class="[
                    'mt-1 w-0.5 flex-1',
                    step.status === 'done' ? 'bg-success' : 'bg-border',
                  ]"
                  style="min-height: 24px"
                />
              </div>
              <div class="min-w-0 flex-1 pb-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-sm font-medium text-foreground">{{ step.title }}</span>
                  <span
                    :class="[
                      'text-[11px]',
                      step.status === 'done' ? 'text-success' : '',
                      step.status === 'current' ? 'text-primary' : '',
                      step.status === 'error' ? 'text-destructive' : '',
                      step.status === 'pending' ? 'text-muted-foreground' : '',
                    ]"
                  >{{ step.statusText }}</span>
                </div>
                <div
                  v-if="step.description"
                  class="mt-0.5 text-xs text-muted-foreground"
                >
                  {{ step.description }}
                </div>
                <div
                  v-if="step.comment"
                  class="mt-1 rounded bg-muted/50 px-2 py-1 text-xs text-foreground/80 whitespace-pre-wrap"
                >
                  审批意见：{{ step.comment }}
                </div>
              </div>
            </li>
          </ol>
        </section>

        <!-- P2-3 抄送人列表 -->
        <section
          v-if="ccTasks.length > 0"
          class="mb-5 rounded-(--style-card-radius) border bg-card p-5"
        >
          <h2 class="mb-3 text-sm font-semibold text-foreground flex items-center gap-2">
            📋 抄送人
            <span class="text-xs font-normal text-muted-foreground">（{{ ccTasks.length }} 人 · 无审批权限）</span>
          </h2>
          <div class="flex flex-wrap gap-2">
            <div
              v-for="cc in ccTasks"
              :key="cc.id"
              class="inline-flex items-center gap-1.5 rounded-full bg-secondary px-3 py-1 text-xs text-secondary-foreground"
            >
              <span class="font-medium">{{ cc.approver_name || userName(String(cc.approver_id ?? '')) || '待指定' }}</span>
              <span
                v-if="cc.node_name"
                class="text-muted-foreground"
              >· {{ cc.node_name }}</span>
            </div>
          </div>
        </section>

        <!-- 评论区 -->
        <section class="mb-5 rounded-(--style-card-radius) border bg-card p-5">
          <h2 class="mb-3 text-sm font-semibold text-foreground">
            评论
          </h2>
          <!-- 评论列表 -->
          <div
            v-if="comments.length === 0"
            class="py-4 text-center text-sm text-muted-foreground"
          >
            暂无评论
          </div>
          <ul
            v-else
            class="mb-4 space-y-3"
          >
            <li
              v-for="c in comments"
              :key="String(c.id)"
              class="flex items-start gap-3"
            >
              <div class="mt-1 h-2 w-2 shrink-0 rounded-full bg-primary/60" />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2 text-xs text-muted-foreground">
                  <span class="font-medium text-foreground">{{ c.user_name || userName(String(c.user_id)) || c.user_id }}</span>
                  <span>·</span>
                  <span>{{ formatDateTime(c.created_at) }}</span>
                </div>
                <p class="mt-1 text-sm leading-relaxed text-foreground">
                  {{ c.content }}
                </p>
              </div>
            </li>
          </ul>
          <!-- 评论输入 -->
          <div class="flex items-start gap-2">
            <Textarea
              v-model="commentInput"
              placeholder="添加评论…"
              rows="2"
              maxlength="500"
              class="flex-1 resize-none"
              :disabled="commentSubmitting"
              @keydown.enter.exact.prevent="submitComment"
            />
            <Button
              size="sm"
              :disabled="!commentInput.trim() || commentSubmitting"
              @click="submitComment"
            >
              发送
            </Button>
          </div>
        </section>

        <!-- 操作区（显隐旗标单源＝approval.detail 出参 actions，注册表能力驱动） -->
        <section
          v-if="canApprove || canReject || canRollback || canRemind || canTransfer"
          class="mb-5 flex items-center gap-3 rounded-(--style-card-radius) border bg-card p-5"
        >
          <Button
            v-if="canApprove"
            variant="default"
            @click="doApprove(selected!)"
          >
            <Check class="mr-1.5 h-4 w-4" />
            通过
          </Button>
          <Button
            v-if="canReject"
            variant="destructive"
            @click="openReject(selected!)"
          >
            <X class="mr-1.5 h-4 w-4" />
            驳回
          </Button>
          <Button
            v-if="canRollback"
            variant="outline"
            class="border-destructive text-destructive hover:bg-destructive/10"
            @click="rollbackDialog = true"
          >
            退回
          </Button>
          <!-- 催办（P0-3）：微信通道未接入时仍落库计数，审批中心站内可见 -->
          <Button
            v-if="canRemind"
            variant="outline"
            @click="doRemind(selected!)"
          >
            <Bell class="mr-1.5 h-4 w-4" />
            催办
          </Button>
          <!-- 转交（P1-1）：当前审批人/店长可将审批转交本店店长/老板 -->
          <Button
            v-if="canTransfer"
            variant="outline"
            @click="openTransfer"
          >
            <CornerUpRight class="mr-1.5 h-4 w-4" />
            转交
          </Button>
          <span
            v-if="remindCount > 0"
            class="text-xs text-amber-600 dark:text-amber-400"
          >
            已催办 {{ remindCount }} 次
          </span>
          <span
            v-if="canApprove"
            class="text-xs text-muted-foreground"
          >当前节点 · {{ myApproverName }}</span>
        </section>

        <!-- 时间线（放到最后） -->
        <section
          v-if="(detail?.timeline?.length || 0) > 0"
          class="mb-5 rounded-(--style-card-radius) border bg-card p-5"
        >
          <h2 class="mb-3 text-sm font-semibold text-foreground">
            时间线
          </h2>
          <ul class="space-y-2">
            <li
              v-for="(tl, idx) in detail!.timeline"
              :key="idx"
              class="flex items-start gap-3 text-sm"
            >
              <div class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground" />
              <div class="min-w-0 flex-1">
                <span class="font-medium text-foreground">{{ timelineActionText(tl.type) }}</span>
                <span
                  v-if="tl.user_name || tl.user_id"
                  class="text-muted-foreground"
                >
                  · {{ tl.user_name || tl.user_id }}
                </span>
                <div
                  v-if="tl.comment"
                  class="mt-0.5 text-xs text-muted-foreground"
                >
                  {{ tl.comment }}
                </div>
              </div>
              <span class="shrink-0 text-xs text-muted-foreground">{{ formatDateTime(tl.at) }}</span>
            </li>
          </ul>
        </section>
      </div>
    </main>

    <!-- 驳回原因 dialog -->
    <Dialog v-model:open="rejectDialog">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>驳回审批单</DialogTitle>
          <DialogDescription class="sr-only">
            填写驳回原因
          </DialogDescription>
        </DialogHeader>
        <Input
          v-model="rejectNote"
          placeholder="请填写驳回原因（必填）"
          maxlength="300"
        />
        <DialogFooter>
          <Button
            variant="outline"
            @click="rejectDialog = false"
          >
            取消
          </Button>
          <Button
            variant="destructive"
            @click="confirmReject"
          >
            确认驳回
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- 退回 dialog（approval.rollback 入参无说明位，只做二次确认） -->
    <Dialog v-model:open="rollbackDialog">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>退回审批</DialogTitle>
          <DialogDescription>
            退回后审批链按流程定义重建，当前节点处理记录作废。此操作不可撤销。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            @click="rollbackDialog = false"
          >
            取消
          </Button>
          <Button
            variant="destructive"
            @click="confirmRollback"
          >
            确认退回
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- 转交 dialog（P1-1）：转交对象须为本店店长/老板（后端校验） -->
    <Dialog v-model:open="transferDialog">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>转交审批</DialogTitle>
          <DialogDescription>
            {{ selected?.title || '' }} · 转交给本店店长/老板后，对方将收到该审批待办。
          </DialogDescription>
        </DialogHeader>
        <div class="grid gap-1.5">
          <Label>转交对象</Label>
          <Select v-model="transferTarget">
            <SelectTrigger><SelectValue placeholder="选择本店店长/老板" /></SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="u in allUsers()"
                :key="String(u.user_id)"
                :value="String(u.user_id)"
              >
                {{ u.display_name || u.nickname || `用户 ${u.user_id}` }}（#{{ u.user_id }}）
              </SelectItem>
            </SelectContent>
          </Select>
          <p class="text-xs text-muted-foreground">
            仅本店店长/老板可接收转交（不符合时后端会提示）。
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            @click="transferDialog = false"
          >
            取消
          </Button>
          <Button
            :disabled="transferSubmitting || !transferTarget"
            @click="confirmTransfer"
          >
            确认转交
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- 批量驳回 dialog（P1-2） -->
    <Dialog v-model:open="batchDialog">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>批量驳回（{{ selItems.length }} 项）</DialogTitle>
          <DialogDescription class="sr-only">
            填写统一驳回原因
          </DialogDescription>
        </DialogHeader>
        <Input
          v-model="batchNote"
          placeholder="请填写统一驳回原因（必填）"
          maxlength="300"
        />
        <DialogFooter>
          <Button
            variant="outline"
            @click="batchDialog = false"
          >
            取消
          </Button>
          <Button
            variant="destructive"
            :disabled="batchSubmitting"
            @click="confirmBatchReject"
          >
            确认驳回
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { toast } from 'vue-sonner';
import { Bell, Check, CornerUpRight, X } from '@lucide/vue';
import { useQueryTab } from '../utils/query-tab';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { post } from '../api/client';
import type {
  ApprovalCenterItemDTO,
  ApprovalDetailActionsDTO,
  ApprovalDetailHeaderDTO,
  ApprovalDetailTaskDTO,
  ApprovalKindConfigDTO,
  ApprovalTimelineEntryDTO,
} from '@app/common';
import { isUploadRef } from '@app/common';
import { resolveAssetUrl, thumbSrc, onThumbError } from '../utils/url';
import RelativeTime from '../components/RelativeTime.vue';
import { allUsers, loadUsers, userName } from '../teams/users';
import { badges, refreshBadges } from '../teams/badges';
import { auth } from '../teams/auth';
import AppLoading from '../components/AppLoading.vue';
import PageHeader from '../components/PageHeader.vue';
import TeamChip from '../components/TeamChip.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { qk, qkPrefix } from '../utils/query-key';

const queryClient = useQueryClient();

/** 审批中心列表行＝契约 `approval.center` 出参 items 行（注册表驱动，无 kind 专属键面）。 */
type ApprovalItem = ApprovalCenterItemDTO;

/**
 * 详情视图模型＝契约 `approval.detail` 出参的通用骨架（header/tasks/timeline/formContent/actions）。
 * 单据业务字段一律走 header.fields 的 label-value 行，页面不持有 kind 专属装配。
 */
interface DetailView {
  header?: ApprovalDetailHeaderDTO;
  tasks?: ApprovalDetailTaskDTO[];
  timeline?: ApprovalTimelineEntryDTO[];
  formContent?: Record<string, unknown> | null;
  actions?: ApprovalDetailActionsDTO;
}

interface StepItem {
  title: string;
  description?: string;
  status: 'done' | 'current' | 'error' | 'pending';
  statusText: string;
  /** 审批意见（tasks 腿出参可空）；进度步在此读它渲染「审批意见」块 */
  comment?: string | null;
}

// 状态
// 范围切换 ↔ URL 锚点（key=scope）。类型候选由 approval.registry 动态提供，kindTab 为本地态。
const SCOPE_TABS = ['todo', 'all', 'initiated'] as const;
const scopeTab = useQueryTab({ key: 'scope', valid: SCOPE_TABS, default: 'todo' });
const kindTab = ref('all');
const selected = ref<ApprovalItem | null>(null);
const detail = ref<DetailView | null>(null);

// 类型候选（approval.registry 注册表快照）
const registryQuery = useQuery({
  queryKey: qk('approval.registry'),
  queryFn: () => post('approval.registry', {}),
  staleTime: 300_000,
  throwOnError: false,
});
const kindList = computed<ApprovalKindConfigDTO[]>(() => registryQuery.data.value || []);
const kindLabelMap = computed<Record<string, string>>(() => {
  const m: Record<string, string> = {};
  for (const k of kindList.value) m[k.kind] = k.label;
  return m;
});

// 附加表单图片渲染
// 引用形态单源 = @app/common 的 isUploadRef（与写侧闸门同一判据），
// 地址解析单源 = utils/url（thumbSrc 缩略图 + onThumbError 回退原图），禁在本页另起拼法。

/** 附加表单字段值是否为图片引用数组；整组元素都是上传引用才算，否则回空数组走原文本渲染。 */
function formImageRefs(val: unknown): string[] {
  if (!Array.isArray(val) || val.length === 0) return [];
  const list = val.filter((v) => v !== null && v !== '').map((v) => String(v));
  return list.length > 0 && list.every((u) => isUploadRef(u)) ? list : [];
}

/** 点击看原图：走 resolveAssetUrl（dev 下 admin 与 API 不同源，相对路径必须拼 API host）。 */
function previewAttachment(raw: string): void {
  const url = resolveAssetUrl(raw);
  if (url) window.open(url, '_blank');
}

// 列表查询
interface ApprovalCenterResult {
  items: ApprovalItem[];
  counts: { todo: number; all: number; initiated: number };
}
const approvalQuery = useQuery<ApprovalCenterResult>({
  queryKey: computed(() => qk('approval.center', {
    kind: kindTab.value === 'all' ? '' : kindTab.value,
    scope: scopeTab.value,
  })),
  queryFn: async (): Promise<ApprovalCenterResult> => {
    const r = await post<ApprovalCenterResult>('approval.center', {
      kind: kindTab.value === 'all' ? '' : kindTab.value,
      scope: scopeTab.value,
    });
    return r;
  },
  staleTime: 30_000,
  // D3 兜底：推送是加速器不是真相源——断线/订阅失败时靠 5 分钟慢轮询追平
  refetchInterval: 300_000,
  throwOnError: false,
});

// 派生：列表数据
const items = computed<ApprovalItem[]>(() => approvalQuery.data.value?.items || []);
const counts = computed(() => approvalQuery.data.value?.counts || { todo: 0, all: 0, initiated: 0 });
watch(() => approvalQuery.error.value, (err) => {
  if (err) toast.error((err).message || '加载失败');
});

// 列表刷新后保持选中（业务逻辑）
watch([items, selected], ([newItems, sel]) => {
  if (!sel) return;
  const stillExists = newItems.some(i => i.kind === sel.kind && i.id === sel.id);
  if (!stillExists) {
    selected.value = newItems[0] || null;
    detail.value = null;
    comments.value = [];
    commentInput.value = '';
    if (selected.value) {
      void selectItem(selected.value); // 复用 selectItem 加载详情
    }
  }
});

const rejectDialog = ref(false);
const rejectNote = ref('');
const rejectTarget = ref<ApprovalItem | null>(null);

// rollback：approval.rollback 整链退回（出参 actions.canRollback 控显隐）
const rollbackDialog = ref(false);

// 评论
interface CommentItem {
  id?: number | string;
  user_id: number | string;
  user_name?: string;
  content: string;
  created_at: string;
}
const comments = ref<CommentItem[]>([]);
const commentInput = ref('');
const commentSubmitting = ref(false);

async function loadComments(it: ApprovalItem, mySeq = detailSeq): Promise<void> {
  try {
    const r = await post<{ comments: CommentItem[] }>('approval.commentList', {
      team_id: it.team_id,
      business_type: it.kind,
      business_id: it.id,
    });
    if (mySeq !== detailSeq) return;
    comments.value = r.comments;
  } catch {
    if (mySeq !== detailSeq) return;
    comments.value = [];
  }
}

async function submitComment(): Promise<void> {
  if (!selected.value) return;
  const content = commentInput.value.trim();
  if (!content) return;
  commentSubmitting.value = true;
  try {
    await post('approval.commentAdd', {
      team_id: selected.value.team_id,
      business_type: selected.value.kind,
      business_id: selected.value.id,
      content,
    });
    commentInput.value = '';
    await loadComments(selected.value);
  } catch (e) {
    toast.error((e as { msg?: string }).msg || (e instanceof Error ? e.message : String(e)) || '评论失败');
  } finally {
    commentSubmitting.value = false;
  }
}

// 枚举映射
const STATUS_TEXT: Record<string, string> = {
  pending: '待审批',
  approved: '已通过',
  done: '已完成',
  rejected: '已驳回',
  cancelled: '已撤回',
  withdrawn: '已撤回',
  transferred: '已转交',
};

// timeline 动作中文
const TIMELINE_ACTION_TEXT: Record<string, string> = {
  submit: '提交',
  approve: '审批通过',
  reject: '审批驳回',
  cancel: '撤回',
  withdraw: '撤销',
  resubmit: '重新提交',
  remind: '催办',
  rollback: '退回',
};

function kindText(k: string): string { return kindLabelMap.value[k] || k; }
function statusText(s: string): string { return STATUS_TEXT[s] || s; }

const kindVariant = 'secondary' as const;

function statusBadgeVariant(s: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (s === 'pending') return 'secondary';
  if (s === 'approved' || s === 'done') return 'outline';
  if (s === 'rejected') return 'destructive';
  if (s === 'cancelled' || s === 'withdrawn') return 'outline';
  return 'default';
}

function timelineActionText(t?: string): string { return t ? TIMELINE_ACTION_TEXT[t] || t : ''; }

function formatDateTime(t?: string | null): string {
  if (!t) return '—';
  return t.slice(0, 16).replace('T', ' ');
}

// 附加表单字段 key → 中文 label（前端 FormSchema.renderer 自动渲染时用 fields.label）
const FORM_FIELD_LABEL: Record<string, string> = {
  remark: '备注',
  reason: '原因',
  description: '描述',
};
function formFieldLabel(key: string): string {
  return FORM_FIELD_LABEL[key] || key;
}

// 详情加载
// N-29 竞态守卫（openDetail 每次自增序号，迟到回包整链丢弃）——
// 连点 A→B 时 A 的迟到回包必须整链丢弃，禁覆盖 B 的详情/评论。
// 〔范式自包含〕本页是该红线的在册唯一范式站点。
let detailSeq = 0;

async function selectItem(it: ApprovalItem): Promise<void> {
  if (selected.value?.kind === it.kind && selected.value.id === it.id) return;
  const mySeq = ++detailSeq;
  selected.value = it;
  detail.value = null;
  comments.value = [];
  commentInput.value = '';
  await loadDetail(it, mySeq);
}

async function loadDetail(it: ApprovalItem, mySeq: number): Promise<void> {
  try {
    const d = await post<DetailView>('approval.detail', {
      team_id: it.team_id,
      business_type: it.kind,
      business_id: it.id,
    });
    if (mySeq !== detailSeq) return;
    detail.value = d;
    await loadComments(it, mySeq);
  } catch (e) {
    if (mySeq !== detailSeq) return;
    toast.error((e as { msg?: string }).msg || (e instanceof Error ? e.message : String(e)) || '加载详情失败');
    detail.value = null;
  }
}

// 审批进度 steps（过滤掉 cc 抄送任务）
const steps = computed<StepItem[]>(() => {
  if (!selected.value) return [];
  // 统一用 detail.tasks 构建；过滤 kind='cc' 的抄送任务
  const allTasks = detail.value?.tasks || [];
  const tasks = allTasks.filter(t => t.kind !== 'cc');
  if (!tasks.length) return [];
  let foundFirstPending = false;
  return [
    {
      title: '发起审批',
      description: `${detail.value?.header?.applicantName || userName(selected.value.member_id == null ? '' : String(selected.value.member_id)) || selected.value.member_name} · ${formatDateTime(selected.value.created_at)}`,
      status: 'done',
      statusText: '已提交',
    },
    ...tasks.map((t) => {
      let stepStatus: StepItem['status'] = 'pending';
      let statusText = '待审批';
      if (t.status === 'done' || t.status === 'approved') {
        stepStatus = 'done';
        statusText = t.review_at ? `已通过 · ${formatDateTime(t.review_at)}` : '已通过';
      } else if (t.status === 'rejected') {
        stepStatus = 'error';
        statusText = t.review_at ? `已驳回 · ${formatDateTime(t.review_at)}` : '已驳回';
      } else if (t.status === 'pending') {
        if (!foundFirstPending) {
          stepStatus = 'current';
          foundFirstPending = true;
          statusText = '待处理';
        }
      }
      return {
        title: t.node_name || '审批节点',
        description: t.approver_name || String(t.approver_id ?? '') || '待指定',
        status: stepStatus,
        statusText,
        comment: t.comment ?? null,
      };
    }),
  ];
});

// 抄送列表
const ccTasks = computed(() => (detail.value?.tasks || []).filter(t => t.kind === 'cc'));

// 操作按钮显隐
// 旗标单源＝detail.actions（服务端按注册表能力 + 身份 + 状态计算），页面不再各自拼 kind 判定。
const canApprove = computed(() => !!detail.value?.actions?.canApprove);
const canReject = computed(() => !!detail.value?.actions?.canReject);
const canRollback = computed(() => !!detail.value?.actions?.canRollback);

/** 审批管理权限点（在册权限点仅 approval.view） */
const REMIND_PERMS = ['approval.view'];

// 催办（P0-3）：待审批 +（我是发起人 或 持审批管理权限）；detail 未加载时按本地判定兜按钮显隐。
// 后端 remind 再兜一次权限，前端判定仅用于按钮显隐。
const canRemind = computed(() => {
  if (!selected.value || selected.value.status !== 'pending') return false;
  if (detail.value?.actions) return detail.value.actions.canRemind;
  // admin.me 的 user.openid 实为 users.id（对齐契约 AuthSessionUserDTO），与 member_id 同口径
  const myId = (auth.user?.openid ?? '');
  const isInitiator = myId !== '' && String(selected.value.member_id ?? '') === myId;
  return isInitiator || REMIND_PERMS.some(p => auth.permissions.includes(p));
});

const remindCount = computed(() => (selected.value?.remind_count ?? 0));

// 转交
/** 单行唯一键（与列表 :key 同构：kind|id） */
function selKey(it: { kind: string; id: number | string }): string {
  return `${it.kind}|${it.id}`;
}

const transferDialog = ref(false);
const transferTarget = ref('');
const transferSubmitting = ref(false);

// 转交可用：当前节点审批人本人 或 店长级权限（后端 owner/审批人兜底校验）
const canTransfer = computed(() => {
  if (!selected.value || selected.value.status !== 'pending') return false;
  return canApprove.value || auth.permissions.includes('task.manage');
});

function openTransfer(): void {
  transferTarget.value = '';
  transferDialog.value = true;
}

async function confirmTransfer(): Promise<void> {
  if (!selected.value || !transferTarget.value) return;
  transferSubmitting.value = true;
  try {
    await post('approval.transfer', {
      team_id: selected.value.team_id,
      business_type: selected.value.kind,
      business_id: selected.value.id,
      target_user_id: transferTarget.value,
    });
    transferDialog.value = false;
    toast.success('已转交');
    void refreshBadges();
    void queryClient.invalidateQueries(qkPrefix('approval'));
  } catch (e) {
    toast.error((e as { msg?: string }).msg || (e instanceof Error ? e.message : String(e)) || '转交失败');
  }
}

// 批量审批
const selKeys = ref<Set<string>>(new Set());
const batchDialog = ref(false);
const batchNote = ref('');
const batchSubmitting = ref(false);

/** 已勾选的待办 item（待我审批 tab） */
const selItems = computed(() => items.value.filter((it) => selKeys.value.has(selKey(it))));

function toggleSelect(it: ApprovalItem): void {
  const k = selKey(it);
  const next = new Set(selKeys.value);
  if (next.has(k)) next.delete(k);
  else next.add(k);
  selKeys.value = next;
}

/** 批量通过：逐条走通用审批引擎 approval.approve */
async function batchApprove(): Promise<void> {
  const targets = selItems.value;
  if (!targets.length) return;
  let okCount = 0;
  const errs: string[] = [];
  for (const it of targets) {
    try {
      await callReview(it, true, '');
      okCount += 1;
    } catch (e) {
      errs.push(`${it.title}：${(e as { msg?: string }).msg || (e instanceof Error ? e.message : String(e)) || '失败'}`);
    }
  }
  selKeys.value = new Set();
  toast.success(`批量通过 ${okCount}/${targets.length} 项${errs.length ? `，${errs.length} 项失败` : ''}`);
  if (errs.length) toast.error(errs[0] ?? '');
  void refreshBadges();
  void queryClient.invalidateQueries(qkPrefix('approval'));
}

function openBatchReject(): void {
  batchNote.value = '';
  batchDialog.value = true;
}

async function confirmBatchReject(): Promise<void> {
  const note = batchNote.value.trim();
  if (!note) {
    toast.error('驳回必须填写原因');
    return;
  }
  const targets = selItems.value;
  if (!targets.length) return;
  batchSubmitting.value = true;
  try {
    let okCount = 0;
    const errs: string[] = [];
    for (const it of targets) {
      try {
        await callReview(it, false, note);
        okCount += 1;
      } catch (e) {
        errs.push(`${it.title}：${(e as { msg?: string }).msg || (e instanceof Error ? e.message : String(e)) || '失败'}`);
      }
    }
    batchDialog.value = false;
    selKeys.value = new Set();
    toast.success(`批量驳回 ${okCount}/${targets.length} 项${errs.length ? `，${errs.length} 项失败` : ''}`);
    if (errs.length) toast.error(errs[0] ?? '');
    void refreshBadges();
    void queryClient.invalidateQueries(qkPrefix('approval'));
  } finally {
    batchSubmitting.value = false;
  }
}

const myApproverName = computed(() => {
  if (!selected.value) return '';
  const tasks = detail.value?.tasks || [];
  const openid = (auth.user?.openid ?? '');
  const mine = tasks.find(t => t.status === 'pending' && String(t.approver_id ?? '') === openid);
  return mine?.approver_name || String(mine?.approver_id ?? '') || '审批人';
});

// 审批操作
async function callReview(item: ApprovalItem, approve: boolean, note: string): Promise<void> {
  await post(approve ? 'approval.approve' : 'approval.reject', {
    team_id: item.team_id,
    business_type: item.kind,
    approval_id: item.approval_id,
    comment: note,
  });
}

function doApprove(item: ApprovalItem): void {
  callReview(item, true, '')
    .then(() => { toast.success('已通过'); void refreshBadges(); void queryClient.invalidateQueries(qkPrefix('approval')); })
    .catch((e: unknown) => toast.error((e as { msg?: string }).msg || (e instanceof Error ? e.message : String(e)) || '操作失败'));
}

function openReject(item: ApprovalItem): void {
  rejectTarget.value = item;
  rejectNote.value = '';
  rejectDialog.value = true;
}

function confirmReject(): void {
  const note = rejectNote.value.trim();
  if (!note) { toast.error('驳回必须填写原因'); return; }
  if (!rejectTarget.value) return;
  const item = rejectTarget.value;
  callReview(item, false, note)
    .then(() => { rejectDialog.value = false; toast.success('已驳回'); void refreshBadges(); void queryClient.invalidateQueries(qkPrefix('approval')); })
    .catch((e: unknown) => toast.error((e as { msg?: string }).msg || (e instanceof Error ? e.message : String(e)) || '操作失败'));
}

async function confirmRollback(): Promise<void> {
  if (!selected.value) return;
  try {
    await post('approval.rollback', {
      team_id: selected.value.team_id,
      business_type: selected.value.kind,
      business_id: selected.value.id,
    });
    rollbackDialog.value = false;
    toast.success('已退回');
    void refreshBadges();
    void queryClient.invalidateQueries(qkPrefix('approval'));
  } catch (e) {
    toast.error((e as { msg?: string }).msg || (e instanceof Error ? e.message : String(e)) || '退回失败');
  }
}

// 催办
async function doRemind(item: ApprovalItem): Promise<void> {
  try {
    const r = await post<{ reminded: boolean; notified: number; remind_count: number; throttled: boolean }>(
      'approval.remind',
      { team_id: item.team_id, business_type: item.kind, business_id: item.id },
    );
    if (r.throttled) {
      toast.info('1 小时内已催办过，请稍后再试');
    } else {
      toast.success('已催办，审批人会收到提醒');
    }
    if (selected.value?.kind === item.kind && selected.value.id === item.id) {
      selected.value.remind_count = r.remind_count;
    }
    void queryClient.invalidateQueries(qkPrefix('approval'));
  } catch (e) {
    toast.error((e as { msg?: string }).msg || (e instanceof Error ? e.message : String(e)) || '催办失败');
  }
}

// 生命周期
// 注：scopeTab 由 useQueryTab 从 URL 恢复；类型候选变化后当前 tab 失效时回落到「全部」。
onMounted(() => {
  void loadUsers();
});
watch(kindList, (ks) => {
  if (kindTab.value !== 'all' && !ks.some(k => k.kind === kindTab.value)) kindTab.value = 'all';
});
</script>
