<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader title="任务中心" />
    <!-- 提示行统一用 text-muted-foreground，不依赖全局 .hint 类。 -->
    <div class="mb-4 text-sm text-muted-foreground">
      <template v-if="allTeamMode">
        全局模板：配置后对所有团队生效（角色任务按各店角色成员展开、店铺任务按各店当天排班展开）
      </template>
      <template v-else>
        循环任务每天 00:10 自动生成实例；核验型任务店员拍照后 AI 按规则自动判定；会签任务需全部负责人完成
      </template>
    </div>

    <Tabs
      :model-value="mainTab"
      @update:model-value="mainTab = String($event)"
    >
      <TabsList>
        <TabsTrigger value="instance">
          任务实例
        </TabsTrigger>
        <TabsTrigger value="list">
          任务清单
        </TabsTrigger>
        <TabsTrigger value="template">
          任务模板
        </TabsTrigger>
      </TabsList>

      <!-- ============ 任务模板 ============ -->
      <TabsContent value="template">
        <!-- 新建/编辑模板： 由内联面板迁为 Dialog；模板列表为模板 tab 主内容 -->
        <Dialog v-model:open="templateDialogOpen">
          <DialogContent class="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{{ editingTitle }}</DialogTitle>
              <DialogDescription class="sr-only">
                新建或编辑循环任务模板
              </DialogDescription>
            </DialogHeader>
            <div class="py-2">
              <div class="mb-2 flex flex-wrap items-center gap-(--gap-base)">
                <Input
                  v-model="form.name"
                  placeholder="任务名（如 收银台整洁巡查）"
                  class="w-[200px]"
                />
                <Select
                  :model-value="form.type"
                  @update:model-value="(v: unknown) => { form.type = String(v); }"
                >
                  <SelectTrigger class="w-[130px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="simple">
                      普通任务
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  :model-value="form.cycle_type"
                  @update:model-value="(v: unknown) => { form.cycle_type = String(v); }"
                >
                  <SelectTrigger class="w-[110px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="opt in cycleOptions"
                      :key="opt.value"
                      :value="opt.value"
                    >
                      {{ opt.label }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  v-if="form.cycle_type !== 'daily'"
                  v-model="form.cycle_days"
                  :placeholder="cycleDaysPlaceholder"
                  class="w-[160px]"
                />
                <Input
                  v-model="form.due_time"
                  placeholder="截止 18:00"
                  class="w-[110px]"
                />
                <Input
                  v-model="form.available_time"
                  placeholder="最早 不限/HH:mm"
                  class="w-[150px]"
                />
                <RadioGroup
                  :model-value="form.mode"
                  class="flex items-center gap-(--gap-lg)"
                  @update:model-value="(v: unknown) => { form.mode = String(v); }"
                >
                  <div class="flex items-center gap-1.5">
                    <RadioGroupItem
                      id="mode-any"
                      value="2"
                    />
                    <Label for="mode-any">或签（任一完成）</Label>
                  </div>
                  <div class="flex items-center gap-1.5">
                    <RadioGroupItem
                      id="mode-all"
                      value="1"
                    />
                    <Label for="mode-all">会签（全部完成）</Label>
                  </div>
                </RadioGroup>
                <Select
                  :model-value="form.priority"
                  @update:model-value="(v: unknown) => { form.priority = String(v); }"
                >
                  <SelectTrigger class="w-[110px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="opt in priorityOptions"
                      :key="opt.value"
                      :value="opt.value"
                    >
                      {{ opt.label }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <!--  批0-b：归属清单下拉补独立字段名——它与「会签/优先级」挤在同一行，
                 没有字段名时老板在后台认不出这是归属入口（现状取证见 docs/方案/2026-10-02 篇 §2.1） -->
                <span class="text-muted-foreground">归属清单</span>
                <Select
                  :model-value="form.task_list_id"
                  @update:model-value="(v: unknown) => { form.task_list_id = v == null ? '' : String(v); }"
                >
                  <SelectTrigger class="w-[170px]">
                    <SelectValue placeholder="（可选）" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="opt in taskListOptions"
                      :key="opt.value"
                      :value="opt.value"
                    >
                      {{ opt.label }}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div class="mb-2 flex flex-wrap items-center gap-(--gap-base)">
                <Select
                  :model-value="form.target"
                  @update:model-value="(v: unknown) => { form.target = String(v); }"
                >
                  <SelectTrigger class="w-[120px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="opt in targetOptions"
                      :key="opt.value"
                      :value="opt.value"
                    >
                      {{ opt.label }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  v-if="form.target === 'role'"
                  :model-value="form.role_id"
                  @update:model-value="(v: unknown) => { form.role_id = v == null ? '' : String(v); }"
                >
                  <SelectTrigger class="w-[160px]">
                    <SelectValue placeholder="选择角色" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="opt in roleOptions"
                      :key="opt.value"
                      :value="opt.value"
                    >
                      {{ opt.label }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  v-if="form.target === 'fixed'"
                  v-model="form.assignee_ids"
                  multiple
                >
                  <SelectTrigger class="w-[240px]">
                    <SelectValue placeholder="选择人员" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="opt in memberOptions"
                      :key="opt.value"
                      :value="opt.value"
                    >
                      {{ opt.label }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <span
                  v-if="form.target === 'store'"
                  class="text-muted-foreground"
                >店铺任务：当天排班的所有人可看/可处理</span>
              </div>
              <!-- 时间窗口配置（available_time/allow_early/deadline_hours/advance_days） -->
              <div class="mb-2 flex flex-wrap items-center gap-(--gap-base) text-sm">
                <label class="flex items-center gap-1.5">
                  <Checkbox
                    :checked="form.allow_early"
                    @update:checked="(v: unknown) => (form.allow_early = v === true)"
                  />
                  <span>允许提前完成</span>
                </label>
                <div class="flex items-center gap-1 text-muted-foreground">
                  <span>超时升级（小时）</span>
                  <Input
                    v-model="form.deadline_hours"
                    type="number"
                    min="0"
                    class="w-[70px]"
                  />
                </div>
                <div class="flex items-center gap-1 text-muted-foreground">
                  <span>提前创建（天）</span>
                  <Input
                    v-model="form.advance_days"
                    type="number"
                    min="0"
                    max="31"
                    class="w-[70px]"
                  />
                </div>
                <span
                  v-if="Number(form.advance_days) > 0"
                  class="text-muted-foreground text-xs"
                >
                  · 例：weekly 周一 + advance_days={{ form.advance_days }} → 周一任务提前 {{ form.advance_days }} 天生成
                </span>
              </div>
              <DialogFooter class="mt-4">
                <Button
                  variant="outline"
                  @click="templateDialogOpen = false; resetTemplateForm();"
                >
                  取消
                </Button>
                <Button @click="saveTemplate">
                  保存模板
                </Button>
              </DialogFooter>
            </div>
          </DialogContent>
        </Dialog>

        <div class="mb-4 rounded-(--style-card-radius) border bg-card p-(--card-p)">
          <div class="mb-3 flex items-center justify-between text-sm font-semibold">
            <span>模板列表</span>
            <Button
              size="sm"
              @click="openCreateTemplate"
            >
              新建模板
            </Button>
          </div>
          <div
            v-if="templates.length === 0"
            class="py-12 text-center text-muted-foreground"
          >
            暂无模板
          </div>
          <div
            v-for="t in templates"
            :key="t.id"
            class="flex items-center gap-2.5 border-b border-border py-2.5 last:border-none"
          >
            <div class="grow">
              <b>{{ t.name }}</b>
              <Badge variant="outline">
                {{ t.type === 'simple' ? '普通' : (t.type || '普通') }}
              </Badge>
              <Badge variant="outline">
                {{ cycleText(t) }}
              </Badge>
              <Badge variant="outline">
                {{ modeText(t.mode) }}
              </Badge>
              <Badge variant="outline">
                {{ priorityText(t.priority) }}
              </Badge>
              <Badge
                v-if="t.task_list_id"
                variant="outline"
              >
                {{ listName(t.task_list_id) }}
              </Badge>
              <Badge
                v-if="!t.enabled"
                variant="outline"
              >
                已停用
              </Badge>
              <div class="text-muted-foreground">
                责任人：{{ assigneeText(t) }} · 截止 {{ t.due_time }}
              </div>
              <!--  需求：列表展示提前完成/超时升级/提前创建 -->
              <div class="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                <span>允许提前完成：{{ t.allow_early ? '是' : '否' }}</span>
                <span>超时升级（小时）：{{ t.deadline_hours ?? 4 }}</span>
                <span>提前创建（天）：{{ t.advance_days ?? 0 }}</span>
              </div>

              <!-- 已挂载表单展示 -->
              <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                <span class="text-muted-foreground">挂载表单：</span>
                <template v-if="mountsFor(t).length">
                  <span
                    v-for="m in mountsFor(t)"
                    :key="m.id"
                    class="inline-flex flex-wrap items-center gap-1.5 rounded border border-border bg-muted/20 px-2 py-1"
                  >
                    <span>{{ slotLabel(m.slot) }} · {{ m.schema_name || ('#' + m.schema_id) }} · v{{ m.version }}</span>
                    <span :class="m.enabled ? 'text-success' : 'text-muted-foreground'">
                      {{ m.enabled ? '启用' : '停用' }}
                    </span>
                    <Select
                      :model-value="mountVersionsDraft[m.id] || m.version"
                      @update:model-value="(v: unknown) => { mountVersionsDraft[m.id] = String(v); }"
                    >
                      <SelectTrigger class="w-[78px] px-2 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem
                          v-for="ver in versionsFor(m.schema_id)"
                          :key="ver.version"
                          :value="ver.version"
                        >v{{ ver.version }}</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      size="xs"
                      variant="outline"
                      @click="updateMountVersion(t, m)"
                    >更新版本</Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      class="px-1 text-destructive"
                      @click="unmount(m)"
                    >取消挂载</Button>
                  </span>
                </template>
                <span
                  v-else
                  class="text-muted-foreground"
                >未挂载</span>
              </div>

              <!-- 挂表单控件（唯一配置入口） -->
              <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                <span class="text-muted-foreground">挂表单：</span>
                <Select
                  :model-value="draftFor(t).slot"
                  @update:model-value="(v: unknown) => { draftFor(t).slot = String(v); }"
                >
                  <SelectTrigger class="w-[132px] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="s in slotOptions"
                      :key="s"
                      :value="s"
                    >
                      {{ slotLabel(s) }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  :model-value="draftFor(t).schema_id"
                  @update:model-value="(v: unknown) => onMountSchemaChange(t, v)"
                >
                  <SelectTrigger class="w-[180px] text-xs">
                    <SelectValue placeholder="选表单" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="s in publishedSchemas"
                      :key="s.id"
                      :value="s.id"
                    >
                      {{ s.name }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  :model-value="draftFor(t).version"
                  :disabled="!draftFor(t).schema_id"
                  @update:model-value="(v: unknown) => { draftFor(t).version = Number(v); }"
                >
                  <SelectTrigger class="w-[92px] text-xs">
                    <SelectValue placeholder="版本" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="ver in versionsFor(draftFor(t).schema_id)"
                      :key="ver.version"
                      :value="ver.version"
                    >
                      v{{ ver.version }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  variant="outline"
                  class="px-2"
                  :disabled="!draftFor(t).schema_id || !draftFor(t).version"
                  @click="mountForm(t)"
                >
                  挂载
                </Button>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              @click="editTemplate(t)"
            >
              编辑
            </Button>
            <Button
              v-if="t.enabled"
              size="sm"
              variant="outline"
              @click="toggleTemplate(t, false)"
            >
              停用
            </Button>
            <Button
              v-else
              size="sm"
              variant="outline"
              @click="toggleTemplate(t, true)"
            >
              启用
            </Button>
          </div>
        </div>
      </TabsContent>

      <!-- ============ 任务实例（#44：左栏店铺选择器 + 右栏实例清单；全店视角默认聚合，不强制选店） ============ -->
      <TabsContent value="instance">
        <div class="flex items-start gap-(--gap-lg)">
          <!--  方案A：main 铺 bg-muted 灰底，aside 店铺树包 bg-card 白卡浮出（hover:bg-muted 反馈在白卡内保持可见） -->
          <aside class="w-[220px] max-h-[calc(100vh-160px)] shrink-0 overflow-auto rounded-(--style-card-radius) border bg-card p-2 text-[13px]">
            <div class="mb-2 flex items-center justify-between rounded-(--style-elem-radius) px-1 text-[13px] font-semibold">
              店铺
            </div>
            <template v-if="auth.teams.length > 1">
              <div
                v-for="opt in instanceTeamOptions"
                :key="opt.value"
                class="cursor-pointer rounded px-2 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted"
                :class="{ 'text-primary bg-primary/10': instanceTeamId === String(opt.value) }"
                @click="instanceTeamId = String(opt.value); onInstanceTeamChange();"
              >
                {{ opt.label }}
              </div>
            </template>
            <template v-else>
              <div class="cursor-pointer rounded bg-primary/10 px-2 py-1.5 text-[13px] font-medium text-primary">
                {{ teamName(auth.teams[0] ? String(auth.teams[0].id) : '') }}
              </div>
            </template>
          </aside>
          <main class="min-w-0 flex-1">
            <div class="flex items-start gap-(--gap-lg)">
              <div
                class="min-w-0 flex-1 rounded-(--style-card-radius) border bg-card p-(--card-p)"
              >
                <div class="mb-3 text-sm font-semibold">
                  任务实例
                </div>
                <div class="mb-2 flex flex-wrap items-center gap-(--gap-base)">
                  <Select
                    :model-value="instStatus"
                    @update:model-value="(v: unknown) => { instStatus = v == null ? '' : String(v); onInstFilterChange(); }"
                  >
                    <SelectTrigger class="w-[130px]">
                      <SelectValue placeholder="状态" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem
                        v-for="opt in statusFilterOptions"
                        :key="opt.value"
                        :value="opt.value"
                      >
                        {{ opt.label }}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <Select
                    :model-value="instCompleted"
                    @update:model-value="(v: unknown) => { instCompleted = v == null ? '' : String(v); onInstFilterChange(); }"
                  >
                    <SelectTrigger class="w-[140px]">
                      <SelectValue placeholder="完成状态" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem
                        v-for="opt in completedFilterOptions"
                        :key="opt.value"
                        :value="opt.value"
                      >
                        {{ opt.label }}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    v-model="instDate"
                    placeholder="日期 YYYY-MM-DD"
                    class="w-[160px]"
                    @keydown.enter="onInstSearch"
                  />
                  <Button
                    variant="outline"
                    @click="onInstSearch"
                  >
                    查询
                  </Button>
                  <!-- 批量关闭（方案 §3.5）：照 InventoryView 批量范式，未选禁用 -->
                  <Button
                    variant="outline"
                    class="text-destructive"
                    :disabled="selectedInstIds.length === 0"
                    @click="openBatchClose"
                  >
                    关闭所选{{ selectedInstIds.length ? `（${selectedInstIds.length}）` : '' }}
                  </Button>
                </div>
                <div
                  v-if="instOverdueCount > 0"
                  class="mt-2 text-destructive"
                >
                  当前筛选内逾期 {{ instOverdueCount }} 项
                </div>
                <div
                  v-if="instLoading"
                  class="py-12 text-center text-muted-foreground"
                >
                  <AppLoading />
                </div>
                <div
                  v-else-if="insts.length === 0"
                  class="py-12 text-center text-muted-foreground"
                >
                  暂无任务实例
                </div>
                <template v-else>
                  <!-- 列头：本页全选（列表非表格，全选入口置于首行；仅可选「可关闭态」实例） -->
                  <div class="flex items-center gap-2.5 border-b border-border py-2 text-[13px] text-muted-foreground">
                    <Checkbox
                      :checked="allInstSelected"
                      :disabled="instSelectableIds.length === 0"
                      class="shrink-0"
                      @update:checked="toggleAllInst"
                    />
                    <span>
                      本页可关闭 {{ instSelectableIds.length }} 项<template v-if="selectedInstIds.length">，已选 {{ selectedInstIds.length }} 项</template>
                    </span>
                  </div>
                  <div
                    v-for="i in insts"
                    :key="i.id"
                    class="flex cursor-pointer items-center gap-2.5 border-b border-border py-2.5 transition-colors last:border-none hover:bg-muted/40"
                    :class="{ 'bg-primary/5': selectedInstanceId === String(i.id) }"
                    @click="selectInstance(i)"
                  >
                    <!-- 可关闭态（pending/submitted/rejected/escalated）才给勾选框；已完成/已关闭不占位对齐 -->
                    <Checkbox
                      v-if="instClosable(i)"
                      :checked="selectedInstIds.includes(String(i.id))"
                      class="shrink-0"
                      @click.stop
                      @update:checked="toggleInstSelect(i.id)"
                    />
                    <span
                      v-else
                      class="w-[14px] shrink-0"
                    />
                    <div class="grow">
                      <b>{{ i.name }}</b>
                      <Badge :variant="statusBadgeVariant(i)">
                        {{ statusTextOf(i) }}
                      </Badge>
                      <Badge

                        v-if="isOverdue(i)"

                        variant="destructive"
                      >
                        已逾期
                      </Badge>
                      <Badge
                        v-if="i.completion_nature === 'overdue'"
                        variant="destructive"
                      >
                        超时完成
                      </Badge>
                      <Badge
                        v-else-if="i.completion_nature === 'early'"
                        variant="outline"
                        class="bg-orange-100 text-orange-700 border-orange-300"
                      >
                        提前完成
                      </Badge>
                      <Badge
                        v-else-if="i.completion_nature === 'normal' && i.completed_at"
                        variant="outline"
                        class="bg-green-100 text-green-700 border-green-300"
                      >
                        正常完成
                      </Badge>
                      <Badge
                        v-if="i.mode"
                        variant="outline"
                      >
                        {{ modeText(i.mode) }}
                      </Badge>
                      <div class="text-muted-foreground">
                        <template v-if="i.mode">
                          <!-- 会签/或签：每个负责人 + 完成状态 -->
                          <div class="flex flex-wrap gap-1.5">
                            <span
                              v-for="(a, idx) in assigneeChips(i)"
                              :key="idx"
                              class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs"
                              :class="a.done ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'"
                            >{{ a.done ? '✓' : '○' }} {{ a.name }}</span>
                          </div>
                        </template>
                        <template v-else>
                          负责人 {{ assigneesText(i) }}
                        </template>
                        · 截止 {{ formatDateTime(i.due_at) }}
                      </div>
                      <div
                        v-if="i.reject_count > 0"
                        class="text-destructive"
                      >
                        已驳回 {{ i.reject_count }} 次
                      </div>
                      <div
                        v-if="i.completed_at"
                        class="text-success"
                      >
                        完成于 {{ formatDateTime(i.completed_at) }}
                      </div>
                    </div>
                    <Button
                      v-if="i.status === 'escalated'"
                      size="sm"
                      @click.stop="selectInstance(i)"
                    >
                      确认完成
                    </Button>
                    <Button
                      v-if="i.status === 'escalated'"
                      size="sm"
                      variant="outline"
                      @click.stop="handleEscalate(i, 'reopen')"
                    >
                      打回重做
                    </Button>
                  </div>
                  <div
                    v-if="instTotal > 0"
                    class="mt-3 flex justify-center"
                  >
                    <Pagination
                      :total="instTotal"
                      :page="instPage"
                      :items-per-page="instPageSize"
                      @update:page="onInstPage"
                    >
                      <template #default="{ page: cur, pageCount }">
                        <PaginationList class="flex items-center gap-1">
                          <PaginationFirst
                            :disabled="cur <= 1"
                            @click="onInstPage(1)"
                          />
                          <PaginationPrevious
                            :disabled="cur <= 1"
                            @click="onInstPage(Math.max(1, cur - 1))"
                          />
                          <template
                            v-for="(item, i) in instPageItems(cur)"
                            :key="i"
                          >
                            <PaginationItem
                              v-if="item.type === 'page'"
                              :value="item.value"
                              :is-active="item.isActive"
                              @click="onInstPage(item.value)"
                            >
                              {{ item.value }}
                            </PaginationItem>
                            <PaginationEllipsis
                              v-else
                              :index="i"
                            />
                          </template>
                          <PaginationNext
                            :disabled="cur >= pageCount"
                            @click="onInstPage(Math.min(pageCount, cur + 1))"
                          />
                          <PaginationLast
                            :disabled="cur >= pageCount"
                            @click="onInstPage(pageCount)"
                          />
                        </PaginationList>
                      </template>
                    </Pagination>
                  </div>
                </template>
              </div>
              <div class="w-[380px] shrink-0 lg:w-[420px]">
                <TaskDetailPanel
                  :instance-id="selectedInstanceId"
                  :team-id="selectedInstanceTeamId"
                  @changed="loadInsts"
                />
              </div>
            </div>
          </main>
        </div>
      </TabsContent>

      <!-- ============ 任务清单 ============ -->
      <!--  批0-b（裁 1 甲 + 裁 3 甲）：清单 tab 不再「全店模式整块禁入」。
           全店模式＝全局清单管理面（建/改/删仅老板）；店铺模式＝本店清单 ∪ 全局清单目录，
           全局行在店视角只读（服务端 getWritableList 对该路径本就 404，按钮跟着隐藏）。 -->
      <TabsContent value="list">
        <div
          v-if="allTeamMode && !canGlobalList"
          class="py-12 text-center text-muted-foreground"
        >
          全局清单仅老板可管理；如需查看本店清单，请在顶栏选择具体店铺
        </div>
        <div
          v-else
          class="mb-4 rounded-(--style-card-radius) border bg-card p-(--card-p)"
        >
          <div class="mb-3 text-sm font-semibold">
            {{ allTeamMode ? '全局任务清单（所有店铺可用）' : '任务清单' }}
          </div>
          <Button
            v-if="!allTeamMode || canGlobalList"
            class="mb-2.5"
            @click="openListCreate"
          >
            {{ allTeamMode ? '新建全局清单' : '新建清单' }}
          </Button>
          <div
            v-if="taskLists.length === 0"
            class="py-12 text-center text-muted-foreground"
          >
            {{ allTeamMode ? '暂无全局清单，可先新建一个（全局清单对所有店铺可见、可挂模板）' : '暂无任务清单，可先新建一个' }}
          </div>
          <div
            v-for="l in taskLists"
            :key="l.id"
            class="flex items-center gap-2.5 border-b border-border py-2.5 last:border-none"
          >
            <div class="grow">
              <b>{{ l.icon ? l.icon + ' ' : '' }}{{ l.name }}</b>
              <Badge
                v-if="isGlobalTaskList(l)"
                variant="outline"
              >
                全局
              </Badge>
              <Badge variant="outline">
                {{ (l.members || []).length }} 成员
              </Badge>
              <Badge variant="outline">
                {{ (l.custom_fields || []).length }} 自定义字段
              </Badge>
              <div
                v-if="(l.members || []).length"
                class="text-muted-foreground"
              >
                成员：{{ listMembersText(l) }}
              </div>
              <div
                v-if="(l.custom_fields || []).length"
                class="text-muted-foreground"
              >
                字段：{{ listFieldsText(l) }}
              </div>
            </div>
            <Button
              v-if="!allTeamMode"
              size="sm"
              variant="outline"
              @click="openListTasks(l)"
            >
              查看任务
            </Button>
            <Button
              v-if="canEditListRow(l)"
              size="sm"
              variant="outline"
              @click="openListEdit(l)"
            >
              编辑
            </Button>
            <Button
              v-if="canEditListRow(l)"
              size="sm"
              variant="outline"
              class="text-destructive"
              @click="removeList(l)"
            >
              删除
            </Button>
          </div>
        </div>
      </TabsContent>
    </Tabs>

    <!-- 清单新建/编辑弹窗 -->
    <Dialog v-model:open="listDialogVisible">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ editingList ? '编辑任务清单' : '新建任务清单' }}</DialogTitle>
          <DialogDescription class="sr-only">
            配置任务清单
          </DialogDescription>
        </DialogHeader>
        <div class="space-y-2">
          <div class="flex items-center gap-(--gap-base)">
            <span class="text-muted-foreground">名称</span>
            <Input
              v-model="listForm.name"
              maxlength="30"
              placeholder="如 每日巡检"
              class="flex-1"
            />
          </div>
          <div class="flex items-center gap-(--gap-base)">
            <span class="text-muted-foreground">图标</span>
            <Input
              v-model="listForm.icon"
              maxlength="8"
              placeholder="emoji 或短字符（可选）"
              class="flex-1"
            />
          </div>
          <!-- 成员候选来自本店 member.list：全店模式（全局清单）无店成员语义，整块收起 -->
          <template v-if="!allTeamMode">
            <div class="mt-3 flex items-center gap-(--gap-base)">
              <span class="text-muted-foreground">成员（默认负责人/关注人）</span>
              <Button
                size="sm"
                variant="outline"
                @click="addMemberRow"
              >
                添加成员
              </Button>
            </div>
            <div
              v-for="(m, idx) in listForm.members"
              :key="idx"
              class="flex items-center gap-(--gap-base)"
            >
              <Select
                :model-value="m.user_id"
                @update:model-value="(v: unknown) => { m.user_id = v == null ? '' : String(v); }"
              >
                <SelectTrigger class="flex-1">
                  <SelectValue placeholder="成员" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem
                    v-for="opt in memberOptions"
                    :key="opt.value"
                    :value="opt.value"
                  >
                    {{ opt.label }}
                  </SelectItem>
                </SelectContent>
              </Select>
              <Select
                :model-value="m.role"
                @update:model-value="(v: unknown) => { m.role = String(v); }"
              >
                <SelectTrigger class="w-[130px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem
                    v-for="opt in memberRoleOptions"
                    :key="opt.value"
                    :value="opt.value"
                  >
                    {{ opt.label }}
                  </SelectItem>
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                size="sm"
                class="text-destructive"
                @click="removeMemberRow(idx)"
              >
                移除
              </Button>
            </div>
            <div
              v-if="listForm.members.length === 0"
              class="text-muted-foreground"
            >
              暂无成员
            </div>
          </template>
          <div class="mt-3 flex items-center gap-(--gap-base)">
            <span class="text-muted-foreground">自定义字段</span>
            <Button
              size="sm"
              variant="outline"
              @click="addFieldRow"
            >
              添加字段
            </Button>
          </div>
          <div
            v-for="(f, idx) in listForm.custom_fields"
            :key="idx"
            class="flex items-center gap-(--gap-base)"
          >
            <Input
              v-model="f.key"
              maxlength="20"
              placeholder="字段名 如 区域"
              class="flex-1"
            />
            <Select
              :model-value="f.type"
              @update:model-value="(v: unknown) => { f.type = String(v); }"
            >
              <SelectTrigger class="w-[110px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="opt in fieldTypeOptions"
                  :key="opt.value"
                  :value="opt.value"
                >
                  {{ opt.label }}
                </SelectItem>
              </SelectContent>
            </Select>
            <Input
              v-if="f.type === 'single_select' || f.type === 'multi_select'"
              v-model="f.options"
              placeholder="选项，逗号分隔"
              class="flex-1"
            />
            <Button
              variant="outline"
              size="sm"
              class="text-destructive"
              @click="removeFieldRow(idx)"
            >
              移除
            </Button>
          </div>
          <div
            v-if="listForm.custom_fields.length === 0"
            class="text-muted-foreground"
          >
            暂无自定义字段
          </div>
          <div
            v-if="listFormError"
            class="text-destructive"
          >
            {{ listFormError }}
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            @click="listDialogVisible = false"
          >
            取消
          </Button>
          <Button @click="saveList">
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- 清单任务查看弹窗 -->
    <Dialog v-model:open="listTasksVisible">
      <DialogContent class="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{{ viewingList ? `清单任务：${viewingList.icon || ''} ${viewingList.name}` : '清单任务' }}</DialogTitle>
          <DialogDescription class="sr-only">
            查看清单任务
          </DialogDescription>
        </DialogHeader>
        <div
          v-if="listTaskItems.length === 0"
          class="py-12 text-center text-muted-foreground"
        >
          暂无任务
        </div>
        <div
          v-for="i in listTaskItems"
          :key="i.id"
          class="flex items-center gap-2.5 border-b border-border py-2.5 last:border-none"
        >
          <div class="grow">
            <b>{{ i.name }}</b>
            <Badge :variant="statusBadgeVariant(i)">
              {{ statusTextOf(i) }}
            </Badge>
            <Badge

              v-if="isOverdue(i)"

              variant="destructive"
            >
              已逾期
            </Badge>
            <div class="text-muted-foreground">
              截止 {{ formatDateTime(i.due_at) }}
            </div>
          </div>
        </div>
        <div
          v-if="listTaskTotal > 0"
          class="mt-3 flex justify-center"
        >
          <Pagination
            :total="listTaskTotal"
            :page="listTaskPage"
            :items-per-page="10"
            @update:page="onListTaskPage"
          >
            <template #default="{ page: cur, pageCount }">
              <PaginationList class="flex items-center gap-1">
                <PaginationPrevious
                  :disabled="cur <= 1"
                  @click="onListTaskPage(Math.max(1, cur - 1))"
                />
                <template
                  v-for="(item, i) in listTaskPageItems(cur)"
                  :key="i"
                >
                  <PaginationItem
                    v-if="item.type === 'page'"
                    :value="item.value"
                    :is-active="item.isActive"
                    @click="onListTaskPage(item.value)"
                  >
                    {{ item.value }}
                  </PaginationItem>
                  <PaginationEllipsis
                    v-else
                    :index="i"
                  />
                </template>
                <PaginationNext
                  :disabled="cur >= pageCount"
                  @click="onListTaskPage(Math.min(pageCount, cur + 1))"
                />
              </PaginationList>
            </template>
          </Pagination>
        </div>
      </DialogContent>
    </Dialog>

    <!-- 删除清单确认（声明式 AlertDialog） -->
    <AlertDialog v-model:open="removeListConfirmOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认删除清单</AlertDialogTitle>
          <AlertDialogDescription>
            确认删除清单「{{ pendingList?.name }}」？
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            class="bg-destructive text-white hover:bg-destructive/90"
            @click="confirmRemoveList"
          >
            确认删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <!-- 批量关闭确认（声明式 AlertDialog，方案 §3.5：二次确认 + 可选关闭原因） -->
    <AlertDialog v-model:open="batchCloseOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>批量关闭确认</AlertDialogTitle>
          <AlertDialogDescription>
            确定关闭选中的 {{ selectedInstIds.length }} 条任务？关闭后仍在列表中可见（状态「已关闭」），
            但不再计入完成率、不可再提交或核验。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div class="space-y-2">
          <Label for="batch-close-note">关闭原因（可选）</Label>
          <Input
            id="batch-close-note"
            v-model="batchCloseNote"
            placeholder="不填则记为「管理端关闭」"
            class="w-full"
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            class="bg-destructive text-white hover:bg-destructive/90"
            @click="confirmBatchClose"
          >
            确认关闭
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <!-- 取消挂载二次确认（声明式 AlertDialog，禁 window.confirm 原生弹窗） -->
    <AlertDialog v-model:open="unmountConfirmOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认取消挂载</AlertDialogTitle>
          <AlertDialogDescription>
            确认取消挂载「{{ pendingMount?.schema_name || ('#' + pendingMount?.schema_id) }}」（{{ pendingMount ? slotLabel(pendingMount.slot) : '' }}）？
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction @click="doUnmountConfirm">
            确认取消挂载
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>

<script setup lang="ts">
import { stringValue } from '@/utils/string-value';
// ── 局部行类型：契约出参映射为 Record<string, unknown>[] 的 action（task.template.list／task.list.list）
//    在此按模板与脚本真实读写键声明最小 shape；实例行走 @app/common 契约 DTO（TaskInstanceWireDTO）──
interface TaskTemplateRow {
  id: number | string
  name: string
  team_id?: number | string
  cycle_type?: 'daily' | 'weekly' | 'monthly'
  cycle_days?: number[]
  target?: 'fixed' | 'role' | 'store'
  role_id?: number | string
  assignee_ids?: Array<number | string>
  assignee_id?: number | string
  members?: Array<{ user_id: number | string; role?: string }>
  custom_fields?: Array<{ key: string; label?: string; type?: string; options?: Array<{ value?: string | number; label?: string }> | unknown[] }> | undefined
  status?: string
  priority?: string
  due_time?: string | null
  available_time?: string | null
  allow_early?: boolean
  deadline_hours?: number
  advance_days?: number
  mode?: number  // 1=会签, 2=或签
  task_list_id?: number | string | null
  type?: string
  enabled?: boolean
  created_at?: string
  updated_at?: string
}
interface TaskListRow {
  id: number | string
  name: string
  icon?: string
  members?: Array<{ user_id: number | string; role?: string }>
  custom_fields?: Array<{ key: string; label?: string; type?: string; options?: Array<{ value?: string | number; label?: string }> | unknown[] }> | undefined
  //  全局档（TaskListDTO 同步）：全局清单 team_id 为空 + scope='global'
  team_id?: number | string | null
  scope?: string
  created_at?: string
}

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { post } from '../api/client';
import type { RoleDTO, TeamMemberListRowDTO, TaskInstanceWireDTO } from '@app/common';
import { toast } from 'vue-sonner';
import { auth, ALL_TEAMS, isAllTeamsScope, toApiTeamScope } from '../teams/auth';
import { isTaskOverdue, isGlobalTaskList } from '../utils/task';
import { can } from '../utils/perm';
import { useQueryTab } from '../utils/query-tab';
import PageHeader from '../components/PageHeader.vue';
import AppLoading from '../components/AppLoading.vue';
import TaskDetailPanel from '../components/TaskDetailPanel.vue';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Pagination, PaginationEllipsis, PaginationFirst, PaginationItem, PaginationLast, PaginationNext, PaginationPrevious } from '@/components/ui/pagination';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PaginationList } from 'reka-ui';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';

const allTeamMode = computed(() => isAllTeamsScope(auth.currentTeamId));
//  全局清单（3 甲「只有后台能改」）：全局档写侧在服务端只认 role.manage（老板档），
// 这里按同一权限点控入口可见性。⚠ 前端判定只管可见性，真正的门是后端 requireAnyPerm（见 utils/perm.ts 头注）。
const canGlobalList = computed(() => can('role.manage'));
// tab ↔ URL 双向锚点（菜单子项 /tasks?tab=list 直达 + 切 tab 写回 URL，刷新停留原 tab）
const TASK_TABS = ['instance', 'list', 'template'] as const;
const mainTab = useQueryTab({ valid: TASK_TABS, default: 'instance' });

const cycleOptions = [
  { label: '每天', value: 'daily' },
  { label: '每周', value: 'weekly' },
  { label: '每月', value: 'monthly' },
];
const priorityOptions = [
  { label: 'P0 紧急', value: 'P0' },
  { label: 'P1 高', value: 'P1' },
  { label: 'P2 中', value: 'P2' },
  { label: 'P3 低', value: 'P3' },
];

const form = ref({
  name: '',
  type: 'simple',
  cycle_type: 'daily',
  cycle_days: '',
  due_time: '17:00',
  available_time: '',
  allow_early: false,
  deadline_hours: '4',
  advance_days: '0',
  target: 'fixed',
  role_id: '',
  assignee_ids: [] as string[],
  // 核验配置由挂载 task_complete 表单表达，模板不承载（表单库 + 挂载配置器）。
  mode: '2',
  priority: 'P2',
  task_list_id: '',
});

const targetOptions = [
  { label: '指定人员', value: 'fixed' },
  { label: '按角色', value: 'role' },
  { label: '店铺任务', value: 'store' },
];

const templates = ref<TaskTemplateRow[]>([]);
const members = ref<TeamMemberListRowDTO[]>([]);
const taskLists = ref<TaskListRow[]>([]);
const roles = ref<RoleDTO[]>([]);
const roleOptions = computed(() =>
  // value 必须与 form.role_id（string）同型：reka-ui valueComparator 对 string 走严格相等，
  // 数字 id value 与字符串绑定恒不匹配 → 下拉「选不中」。
  roles.value.map((r) => ({ label: r.name, value: String(r.id) }))
);

const cycleDaysPlaceholder = computed(() =>
  form.value.cycle_type === 'weekly' ? '周几（1-7，逗号分隔）' : '几号（1-31，逗号分隔）'
);
const memberOptions = computed(() =>
  members.value.filter((m) => m.status === 'active').map((m) => ({ label: m.display_name || m.nickname || m.user_id, value: String(m.user_id) }))
);
const taskListOptions = computed(() => taskLists.value.map((l) => ({
  // 店模式下目录含全局清单（裁 1 甲：全局清单所有店可挑），补「（全局）」后缀与店级清单区分
  label: isGlobalTaskList(l) ? `${l.name}（全局）` : l.name,
  value: String(l.id),
})));

// ---- 模板编辑 + 挂表单（挂载唯一配置入口；FormMountView 已降级为只读审计） ----
interface TaskTemplateMount {
  id: number;
  slot: string;
  ref_type: string;
  ref_id: number | null;
  schema_id: number;
  version: number;
  enabled: boolean;
  ordinal: number;
  /** 挂载表单展示名（服务端 list 平铺单键；关系缺失为 null） */
  schema_name?: string | null;
}
/** slot 展示名（canon form_mount_slot 枚举派生） */
const SLOT_LABELS: Record<string, string> = {
  task_complete: '任务完成表单',
};
function slotLabel(slot: string): string {
  return SLOT_LABELS[slot] || slot;
}

const editingTemplateId = ref<string | null>(null);
// 模板新建/编辑弹窗可见性
const templateDialogOpen = ref(false);
const editingTitle = computed(() => {
  const t = templates.value.find((x) => String(x.id) === editingTemplateId.value);
  return t ? `编辑模板：${t.name}` : '新建任务模板';
});

// 挂载数据源（form_mount.list 全部，按 ref_type=task_template 归组展示）
const allMounts = ref<TaskTemplateMount[]>([]);
const mountsByTemplateId = computed<Record<string, TaskTemplateMount[]>>(() => {
  const map: Record<string, TaskTemplateMount[]> = {};
  for (const m of allMounts.value) {
    if (m.ref_type !== 'task_template' || m.ref_id == null) continue;
    const k = String(m.ref_id);
    (map[k] ??= []).push(m);
  }
  return map;
});
function mountsFor(t: TaskTemplateRow): TaskTemplateMount[] {
  return mountsByTemplateId.value[String(t.id)] || [];
}
/** 可挂槽位：默认 task_complete + 现有挂载中出现过的注册槽位 */
const slotOptions = computed(() => {
  const set = new Set<string>(['task_complete']);
  for (const m of allMounts.value) set.add(m.slot);
  return [...set];
});

const publishedSchemas = ref<Array<{ id: number; name: string; current_version: number }>>([]);
const versionsOf = reactive<Record<number, Array<{ version: number; created_at: string | null }>>>({});
/** 每模板「挂表单」草稿（key=模板 id） */
const mountDrafts = reactive<Record<number, { schema_id: number | null; version: number | null; slot: string }>>({});
function draftFor(t: TaskTemplateRow): { schema_id: number | null; version: number | null; slot: string } {
  const key = Number(t.id);
  if (!mountDrafts[key]) mountDrafts[key] = { schema_id: null, version: null, slot: 'task_complete' };
  return mountDrafts[key];
}
/** 每挂载「更新版本」选择（key=挂载 id） */
const mountVersionsDraft = reactive<Record<number, string>>({});
function versionsFor(schemaId: number | null | undefined): Array<{ version: number; created_at: string | null }> {
  if (!schemaId) return [];
  return versionsOf[schemaId] || [];
}

async function loadVersions(schemaId: number): Promise<void> {
  if (versionsOf[schemaId] && versionsOf[schemaId].length > 0) return;
  try {
    const rows = await post('form_schema.versions', { id: schemaId });
    versionsOf[schemaId] = Array.isArray(rows)
      ? rows.map((r) => ({ version: r.version, created_at: r.created_at ?? null }))
      : [];
  } catch {
    versionsOf[schemaId] = [];
  }
}
/** 并行拉 挂载全量 + 已发布表单 + 各表单版本（owner 视角，与 team 无关） */
async function loadMountConfig(): Promise<void> {
  try {
    const [allT, schemas] = await Promise.all([
      post('form_mount.list', {}),
      post('form_schema.list', { status: 'published' }),
    ]);
    allMounts.value = Array.isArray(allT)
      ? allT.filter((m) => typeof m.id === 'number').map((m) => m as TaskTemplateMount)
      : [];
    publishedSchemas.value = Array.isArray(schemas)
      ? schemas.map((s) => ({ id: s.id, name: s.name, current_version: s.current_version }))
      : [];
    await Promise.all(publishedSchemas.value.map((s) => loadVersions(s.id)));
  } catch (e) {
    console.warn(e);
  }
}

function onMountSchemaChange(t: TaskTemplateRow, v: unknown): void {
  const d = draftFor(t);
  const sid = Number(v);
  d.schema_id = Number.isInteger(sid) && sid > 0 ? sid : null;
  const vs = d.schema_id ? versionsOf[d.schema_id] || [] : [];
  d.version = vs.length ? vs[0]?.version ?? null : null;
  if (d.schema_id) void loadVersions(d.schema_id);
}
async function mountForm(t: TaskTemplateRow): Promise<void> {
  const d = draftFor(t);
  if (!d.schema_id || !d.version) { toast.error('请先选表单和版本'); return; }
  try {
    await post('form_mount.save', {
      slot: d.slot,
      ref_type: 'task_template',
      ref_id: Number(t.id),
      schema_id: d.schema_id,
      version: d.version,
      enabled: true,
    });
    toast.success('已挂载');
    await load();
  } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
}
async function updateMountVersion(t: TaskTemplateRow, m: TaskTemplateMount): Promise<void> {
  const v = Number(mountVersionsDraft[m.id] ?? m.version);
  if (!Number.isInteger(v) || v < 1) return;
  try {
    await post('form_mount.save', {
      id: m.id,
      slot: m.slot,
      ref_type: 'task_template',
      ref_id: Number(t.id),
      schema_id: m.schema_id,
      version: v,
      enabled: true,
    });
    toast.success('已更新版本');
    await load();
  } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
}
const unmountConfirmOpen = ref(false);
const pendingMount = ref<TaskTemplateMount | null>(null);

function unmount(m: TaskTemplateMount): void {
  pendingMount.value = m;
  unmountConfirmOpen.value = true;
}

async function doUnmountConfirm(): Promise<void> {
  unmountConfirmOpen.value = false;
  const m = pendingMount.value;
  if (!m) return;
  try {
    await post('form_mount.delete', { id: m.id });
    toast.success('已取消挂载');
    await load();
  } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
}
function editTemplate(t: TaskTemplateRow): void {
  form.value.name = t.name || '';
  form.value.type = t.type || 'simple';
  form.value.cycle_type = t.cycle_type || 'daily';
  form.value.cycle_days = Array.isArray(t.cycle_days) ? t.cycle_days.join(',') : '';
  form.value.due_time = t.due_time || '';
  form.value.available_time = t.available_time || '';
  form.value.allow_early = !!t.allow_early;
  form.value.deadline_hours = String(t.deadline_hours ?? 4);
  form.value.advance_days = String(t.advance_days ?? 0);
  form.value.target = t.target || 'fixed';
  form.value.role_id = t.role_id != null ? String(t.role_id) : '';
  form.value.assignee_ids = Array.isArray(t.assignee_ids) ? t.assignee_ids.map(String) : [];
  form.value.mode = String(Number(t.mode) === 1 ? 1 : 2);
  form.value.priority = t.priority || 'P2';
  form.value.task_list_id = t.task_list_id != null ? String(t.task_list_id) : '';
  editingTemplateId.value = String(t.id);
  templateDialogOpen.value = true;
}

/** ：新建模板入口（弹窗） */
function openCreateTemplate(): void {
  resetTemplateForm();
  editingTemplateId.value = null;
  templateDialogOpen.value = true;
}
function resetTemplateForm(): void {
  form.value = {
    name: '', type: 'simple', cycle_type: 'daily', cycle_days: '', due_time: '17:00',
    available_time: '', allow_early: false, deadline_hours: '4', advance_days: '0',
    target: 'fixed', role_id: '', assignee_ids: [],
    mode: '2', priority: 'P2', task_list_id: '',
  };
}

const memberRoleOptions = [
  { label: '所有者', value: 'owner' },
  { label: '可编辑', value: 'editor' },
  { label: '只读', value: 'viewer' },
];
const fieldTypeOptions = [
  { label: '文本', value: 'text' },
  { label: '数字', value: 'number' },
  { label: '日期时间', value: 'datetime' },
  { label: '单选', value: 'single_select' },
  { label: '多选', value: 'multi_select' },
  { label: '成员', value: 'member' },
];

// ---- 实例列表 ----
// 筛选「全部」用哨兵值（reka-ui SelectItem 禁止空串 value，空串专用于 clear/placeholder，违反会抛 SelectItem must have a value prop 报错）
const FILTER_ALL: string = ALL_TEAMS;
// 实例 tab 左栏店铺选择器状态（独立于顶栏 auth.currentTeamId：全店视角下可临时聚焦单店，#44）
const instanceTeamId = ref<string>(FILTER_ALL);
// 单店模式下实例左栏选当前店（顶栏同步）；多店默认全店
const instanceTeamOptions = computed(() => [
  { label: '全部店铺', value: FILTER_ALL },
  ...auth.teams.map((s) => ({ label: s.name, value: s.id })),
]);
function onInstanceTeamChange(): void {
  instPage.value = 1;
  void loadInsts();
}
function teamName(id: string): string {
  // 与 InventoryView 同规约：String() 归一化匹配 + 兜底字符串化（.localeCompare 安全）
  const s = auth.teams.find((x) => String(x.id) === id);
  return s?.name ?? id;
}
const instStatus = ref(FILTER_ALL);
const instLoading = ref(false);
const instCompleted = ref(FILTER_ALL);
const instDate = ref('');
const insts = ref<TaskInstanceWireDTO[]>([]);
const instPage = ref(1);
const instPageSize = ref(10);
const instTotal = ref(0);
const instOverdueCount = ref(0);
const statusFilterOptions = [
  { label: '全部状态', value: FILTER_ALL },
  { label: '待完成', value: 'pending' },
  { label: '待核验', value: 'submitted' },
  { label: '已完成', value: 'verified' },
  { label: '已驳回', value: 'rejected' },
  { label: '已升级', value: 'escalated' },
  // 已关闭（方案：管理端多选关闭后的终态）
  { label: '已关闭', value: 'closed' },
];
const completedFilterOptions = [
  { label: '全部完成状态', value: FILTER_ALL },
  { label: '未完成', value: '0' },
  { label: '已完成', value: '1' },
];

// ---- 清单编辑 ----
const listDialogVisible = ref(false);
const editingList = ref<TaskListRow | null>(null);
const listFormError = ref('');
const listForm = ref({
  name: '',
  icon: '',
  members: [] as Array<{ user_id: string; role: string }>,
  custom_fields: [] as Array<{ key: string; type: string; options: string }>,
});

// ---- 清单任务查看 ----
const listTasksVisible = ref(false);
const viewingList = ref<TaskListRow | null>(null);
const listTaskItems = ref<TaskInstanceWireDTO[]>([]);
const listTaskPage = ref(1);
const listTaskTotal = ref(0);

function cycleText(t: TaskTemplateRow): string {
  if (t.cycle_type === 'daily') return '每天';
  const days = Array.isArray(t.cycle_days) ? t.cycle_days : [];
  if (t.cycle_type === 'weekly') return `每周 ${days.join('/')}`;
  return `每月 ${days.join('/')} 号`;
}
function assigneeText(t: TaskTemplateRow): string {
  const target = t.target || 'fixed';
  if (target === 'role') return `按角色（${roleName(t.role_id) || t.role_id || '未指定'}）`;
  if (target === 'store') return '店铺任务（当天值班人员）';
  const ids = Array.isArray(t.assignee_ids) ? t.assignee_ids : [];
  return ids.map((id) => memberName(String(id))).join('、') || '未指定';
}
function memberName(id: unknown): string | number | null {
  const sid = stringValue(id ?? '')
  const m = members.value.find((x) => String(x.user_id) === sid)
  return m ? m.display_name || m.nickname || m.user_id : sid || '未指定'
}
/** user_id 列表 → 姓名列表：优先后端派生名（task.list/task.detail 的 _*_names，跨店聚合唯一可靠来源），本地 member.list 仅兜底。 */
function namesOf(ids: Array<unknown>, derived: unknown): Array<string | number | null> {
  const list = Array.isArray(ids) ? ids : [];
  const dv = Array.isArray(derived) ? derived.map(String) : [];
  return list.map((id, idx) => dv[idx] || memberName(id));
}
function roleName(id: unknown): string {
  const sid = stringValue(id ?? '')
  const r = roles.value.find((x) => String(x.id) === sid)
  return r ? r.name : sid
}
function modeText(mode?: number | string): string {
  const v = Number(mode);
  if (v === 1) return '会签';
  if (v === 2) return '或签';
  return '';
}
function priorityText(p?: string): string {
  const map: Record<string, string> = { P0: 'P0 紧急', P1: 'P1 高', P2: 'P2 中', P3: 'P3 低' };
  return p ? (map[p] || p) : '';
}
function listName(listId: number | string | null | undefined): string | number | null | undefined {
  const l = taskLists.value.find((x) => x.id === listId);
  return l ? l.name : listId;
}

function decorateInstance(i: TaskInstanceWireDTO): TaskInstanceWireDTO & { _overdue: boolean } {
  return { ...i, _overdue: isOverdue(i) };
}
function isOverdue(i: TaskInstanceWireDTO): boolean {
  // 后端实例已带 overdue 计算字段（更权威），缺失时前端兜底
  return typeof i.overdue === 'boolean' ? i.overdue : isTaskOverdue(i);
}
function statusTextOf(i: TaskInstanceWireDTO): string {
  const map: Record<string, string> = {
    pending: '待完成', submitted: '待核验', verified: '已完成', completed: '已完成',
    rejected: '已驳回', escalated: '已升级',
    // 已关闭（方案 §3.5）：管理端多选关闭后的业务终态
    closed: '已关闭',
  };
  return map[i.status] || i.status;
}
function statusBadgeVariant(i: TaskInstanceWireDTO): 'success' | 'destructive' | 'secondary' {
  if (i.status === 'verified' || i.status === 'completed') return 'success';
  if (i.status === 'escalated' || i.status === 'rejected') return 'destructive';
  // closed / pending / submitted 均走 secondary：closed 是「已停」而非失败，不套 destructive
  return 'secondary';
}
function formatDateTime(t?: string | null): string {
  if (!t) return '—';
  return t.slice(0, 16).replace('T', ' ');
}
function assigneesText(i: TaskInstanceWireDTO): string {
  const ids = Array.isArray(i.assignee_ids) ? i.assignee_ids : [];
  const names = namesOf(ids.length ? ids : [i.assignee_id], i._assignee_names);
  return names.join('、') || '未指定';
}
/** 会签/或签模式：每个负责人 + 完成状态（✓ 已完成 / 待办） */
function assigneeChips(i: TaskInstanceWireDTO): Array<{ name: string | number | null; done: boolean }> {
  const ids = Array.isArray(i.assignee_ids) ? i.assignee_ids : (i.assignee_id != null ? [i.assignee_id] : []);
  const doneSet = new Set(i.completed_by.map((x: unknown) => String(x)));
  const names = namesOf(ids, i._assignee_names);
  return ids.map((id: unknown, idx: number) => ({
    name: names[idx] ?? null,
    done: doneSet.has(String(id)),
  }));
}

function currentTeamId(): string {
  return toApiTeamScope(auth.currentTeamId) ?? '';
}

async function load(): Promise<void> {
  const teamId = currentTeamId();
  // 角色库平台级，全店/单店模式都需要
  post<{ roles: RoleDTO[] }>('role.list', {}).then((r) => { roles.value = r.roles; }).catch(() => { roles.value = []; });
  // 左栏店铺选择器跟随顶栏全局范围（#44）：顶栏具体店 → 同步该店；顶栏全店 → 全店聚合（不强制选店）；左栏内独立聚焦在顶栏不变时保持
  instanceTeamId.value = teamId || FILTER_ALL;
  // 实例数据统一由左栏选择器驱动（loadInsts），模板/成员/清单按顶栏上下文加载
  void loadInsts();
  // 挂载配置（owner 视角：无 team_id 查全量）每次页面数据刷新时拉一次
  void loadMountConfig();
  if (!teamId) {
    // 全店模式：成员不适用；清单加载**全局档**（批0-b）。服务端该通道只认
    // role.manage，非老板回 403 → 静默置空（后台全店模式对店员本就无清单面，不弹错）。
    members.value = [];
    post<{ lists: TaskListRow[] }>('task.list.list', {})
      .then((r) => { taskLists.value = r.lists; })
      .catch(() => { taskLists.value = []; });
    try {
      const tpls = await post<{ templates: TaskTemplateRow[] }>('task.template.list', {});
      templates.value = tpls.templates;
    } catch (e) {
      templates.value = [];
      toast.error((e instanceof Error ? e.message : String(e)) || '模板加载失败');
    }
    return;
  }
  try {
    const [tpls, mem, lists] = await Promise.all([
      post<{ templates: TaskTemplateRow[] }>('task.template.list', { team_id: teamId }),
      post('member.list', { team_id: teamId }),
      post<{ lists: TaskListRow[] }>('task.list.list', { team_id: teamId }).catch(() => ({ lists: [] })),
    ]);
    templates.value = tpls.templates;
    members.value = mem.members;
    taskLists.value = lists.lists;
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '任务数据加载失败');
  }
}



async function saveTemplate(): Promise<void> {
  const cycleDays = form.value.cycle_days
    .split(/[,，]/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 31);
  const teamId = currentTeamId(); // 全店模式 → 空 = 全局模板
  try {
    const payload: Record<string, unknown> = {
      name: form.value.name,
      type: form.value.type,
      cycle_type: form.value.cycle_type,
      cycle_days: cycleDays,
      due_time: form.value.due_time,
      available_time: form.value.available_time || null,
      allow_early: form.value.allow_early,
      deadline_hours: Number(form.value.deadline_hours) || 4,
      advance_days: Number(form.value.advance_days) || 0,
      target: form.value.target,
      role_id: form.value.target === 'role' ? form.value.role_id : undefined,
      assignee_ids: form.value.target === 'fixed' ? form.value.assignee_ids : [],
      mode: Number(form.value.mode),
      priority: form.value.priority,
      task_list_id: form.value.task_list_id || undefined,
    };
    if (teamId) payload.team_id = teamId;
    if (editingTemplateId.value) payload.template_id = Number(editingTemplateId.value);
    await post('task.template.upsert', payload);
    editingTemplateId.value = null;
    resetTemplateForm();
    templateDialogOpen.value = false;
    await load();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '保存失败');
  }
}

async function toggleTemplate(t: TaskTemplateRow, enabled: boolean): Promise<void> {
  try {
    await post('task.template.disable', { team_id: auth.currentTeamId, template_id: t.id, enabled });
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

async function handleEscalate(i: TaskInstanceWireDTO, action: string): Promise<void> {
  try {
    await post('task.escalate.handle', { team_id: auth.currentTeamId, instance_id: i.id, action });
    await loadInsts();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

// ---- 实例详情（右侧栏）----
// 点击列表行 → 右栏 TaskDetailPanel 拉 task.detail 展示；escalated 处理（确认完成/打回）在栏内完成。
const selectedInstanceId = ref<string | null>(null);
const selectedInstanceTeamId = ref<string | number | null>(null);
function selectInstance(i: TaskInstanceWireDTO): void {
  selectedInstanceId.value = String(i.id);
  selectedInstanceTeamId.value = i.team_id;
}

// ---- 批量关闭选择态（方案 §3.5，照 InventoryView 批量范式）----
/** 可关闭态：与后端 batchCloseInstances 的 CLOSABLE_STATUS 一字对齐；verified 不给关（保住完成记录可信） */
const CLOSABLE_STATUS = ['pending', 'submitted', 'rejected', 'escalated'];
const selectedInstIds = ref<string[]>([]);
const batchCloseOpen = ref(false);
const batchCloseNote = ref('');

function instClosable(i: TaskInstanceWireDTO): boolean {
  return CLOSABLE_STATUS.includes(i.status);
}
/** 全选的作用域 = 本页可选 id（跨页「全选」含义不清，且未加载的 id 不该被关） */
const instSelectableIds = computed<string[]>(() =>
  insts.value.filter((i: TaskInstanceWireDTO) => instClosable(i)).map((i: TaskInstanceWireDTO) => String(i.id)),
);
const allInstSelected = computed<boolean>(() =>
  instSelectableIds.value.length > 0 && instSelectableIds.value.every((id) => selectedInstIds.value.includes(id)),
);
function toggleInstSelect(id: unknown): void {
  if (id == null) return;
  const sid = stringValue(id);
  selectedInstIds.value = selectedInstIds.value.includes(sid)
    ? selectedInstIds.value.filter((x) => x !== sid)
    : [...selectedInstIds.value, sid];
}
function toggleAllInst(): void {
  selectedInstIds.value = allInstSelected.value
    ? selectedInstIds.value.filter((id) => !instSelectableIds.value.includes(id))
    : [...new Set([...selectedInstIds.value, ...instSelectableIds.value])];
}
function openBatchClose(): void {
  if (!selectedInstIds.value.length) return;
  batchCloseNote.value = '';
  batchCloseOpen.value = true;
}
/** 关闭走 task.batchClose（部分成功语义）：skipped 不整批失败，逐条原因汇总提示 */
async function confirmBatchClose(): Promise<void> {
  const ids = selectedInstIds.value.map(Number).filter((n) => Number.isFinite(n));
  // 左栏限定「全部店铺」时无法确定归属店（入参 team_id 必填）→ 要求先选具体店铺
  const scope = instanceTeamId.value;
  batchCloseOpen.value = false;
  if (!ids.length || !scope || scope === FILTER_ALL) {
    toast.error('请先在左侧选择一个具体店铺，再批量关闭');
    return;
  }
  try {
    const r = await post<{ closed: number; skipped: Array<{ instance_id: number; reason: string }> }>(
      'task.batchClose',
      { team_id: scope, instance_ids: ids, ...(batchCloseNote.value.trim() ? { note: batchCloseNote.value.trim() } : {}) },
    );
    const closed = r.closed;
    const skipped = r.skipped;
    if (closed) toast.success(`已关闭 ${closed} 条任务`);
    if (skipped.length) {
      toast.warning(`${skipped.length} 条未关闭：${skipped[0]?.reason ?? ''}${skipped.length > 1 ? ' 等' : ''}`);
    }
    selectedInstIds.value = [];
    await loadInsts();
  } catch (e) {
    console.warn(e);
    toast.error('关闭失败，请重试');
  }
}

// ---- 实例分页/筛选 ----
function onInstSearch(): void {
  instPage.value = 1;
  void loadInsts();
}
function onInstFilterChange(): void {
  instPage.value = 1;
  void loadInsts();
}
function onInstPage(p: number): void {
  instPage.value = p;
  void loadInsts();
}
/** 分页数字项（窗口：首尾 + 当前页 ±2，间隙插省略号）。 */
function instPageItems(cur: number): Array<{ type: 'page'; value: number; isActive: boolean } | { type: 'ellipsis' }> {
  const pages = Math.max(1, Math.ceil(instTotal.value / instPageSize.value));
  const set = new Set<number>([1, pages]);
  for (let p = cur - 2; p <= cur + 2; p++) if (p >= 1 && p <= pages) set.add(p);
  const sorted = [...set].sort((a, b) => a - b);
  const items: Array<{ type: 'page'; value: number; isActive: boolean } | { type: 'ellipsis' }> = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) items.push({ type: 'ellipsis' });
    items.push({ type: 'page', value: p, isActive: p === cur });
    prev = p;
  }
  return items;
}
function listTaskPageItems(cur: number): Array<{ type: 'page'; value: number; isActive: boolean } | { type: 'ellipsis' }> {
  const pages = Math.max(1, Math.ceil(listTaskTotal.value / 10));
  const set = new Set<number>([1, pages]);
  for (let p = cur - 2; p <= cur + 2; p++) if (p >= 1 && p <= pages) set.add(p);
  const sorted = [...set].sort((a, b) => a - b);
  const items: Array<{ type: 'page'; value: number; isActive: boolean } | { type: 'ellipsis' }> = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) items.push({ type: 'ellipsis' });
    items.push({ type: 'page', value: p, isActive: p === cur });
    prev = p;
  }
  return items;
}
async function loadInsts(): Promise<void> {
  // 实例 tab 左栏店铺选择器优先；FILTER_ALL（全店视角，含单店用户默认态）→ 不传 team_id，后端跨店聚合所有可见店（owner/manager 全量）
  const teamId = instanceTeamId.value === FILTER_ALL ? '' : instanceTeamId.value;
  instLoading.value = true;
  try {
    const params: Record<string, unknown> = { page: instPage.value, page_size: instPageSize.value };
    if (teamId) params.team_id = teamId;
    if (instStatus.value && instStatus.value !== FILTER_ALL) params.status = instStatus.value;
    if (instCompleted.value === '1') params.completed = true;
    else if (instCompleted.value === '0') params.completed = false;
    if (instDate.value) params.date = instDate.value;
    const r = await post<{ instances: TaskInstanceWireDTO[]; total: number; overdue_count: number }>('task.list', params);
    insts.value = r.instances.map(decorateInstance);
    instTotal.value = typeof r.total === 'number' ? r.total : insts.value.length;
    instOverdueCount.value = typeof r.overdue_count === 'number' ? r.overdue_count : 0;
    // 选择作用域限定本页：筛选/翻页后丢弃已不在列表中的残留 id（防「关了看不见的任务」）
    const visible = new Set(insts.value.map((i: TaskInstanceWireDTO) => String(i.id)));
    selectedInstIds.value = selectedInstIds.value.filter((id) => visible.has(id));
  } catch (e) {
    console.warn(e);
  } finally {
    instLoading.value = false;
  }
}

// ---- 任务清单管理 ----
function listMembersText(l: TaskListRow): string {
  const ms = l.members || [];
  const roleLabel: Record<string, string> = { owner: '所有者', editor: '可编辑', viewer: '只读' };
  return ms.map((m: { user_id: number | string; role?: string }) => `${memberName(String(m.user_id))}（${roleLabel[m.role ?? ''] ?? m.role}）`).join('、');
}
function listFieldsText(l: TaskListRow): string {
  const fs = l.custom_fields || [];
  return fs.map((f: { key: string }) => f.key).join('、');
}
/**
 * 当前视角下该行可否改/删（与服务端 getWritableList 的两通道一一对应）：
 *  · 全店模式＝全局清单通道，仅老板（canGlobalList）；
 *  · 店铺模式＝本店清单通道，全局行只读（店视角碰全局清单服务端 404）。
 */
function canEditListRow(l: TaskListRow): boolean {
  return allTeamMode.value ? canGlobalList.value : !isGlobalTaskList(l);
}
function openListCreate(): void {
  editingList.value = null;
  listFormError.value = '';
  listForm.value = { name: '', icon: '', members: [], custom_fields: [] };
  listDialogVisible.value = true;
}
function openListEdit(l: TaskListRow): void {
  editingList.value = l;
  listFormError.value = '';
  listForm.value = {
    name: l.name || '',
    icon: l.icon || '',
    members: (l.members || []).map((m: { user_id: number | string; role?: string }) => ({ user_id: String(m.user_id), role: m.role || 'viewer' })),
    custom_fields: (l.custom_fields || []).map((f: { key: string; label?: string; type?: string; options?: unknown[] }) => ({
      key: f.key,
      type: f.type || 'text',
      options: Array.isArray(f.options) ? f.options.join(',') : '',
    })),
  };
  listDialogVisible.value = true;
}
function addMemberRow(): void {
  listForm.value.members.push({ user_id: '', role: 'viewer' });
}
function removeMemberRow(idx: number): void {
  listForm.value.members.splice(idx, 1);
}
function addFieldRow(): void {
  listForm.value.custom_fields.push({ key: '', type: 'text', options: '' });
}
function removeFieldRow(idx: number): void {
  listForm.value.custom_fields.splice(idx, 1);
}
/** 编辑器的自定义字段规范形态：diff 比对口径与 upsert 载荷共用一份（禁两处各写一份） */
function normListField(f: { key: string; type?: string; options?: unknown[] }): { key: string; type: string; options?: string[] } {
  const type = f.type || 'text';
  const out: { key: string; type: string; options?: string[] } = { key: f.key, type };
  if (type === 'single_select' || type === 'multi_select') out.options = (f.options ?? []).map(String);
  return out;
}
/**
 * 编辑态自定义字段落库通道＝`task.list.customField.upsert`（已在库：registry 绑定 →
 * TasksController.listCustomField → task-lists.upsertCustomField，服务端按 key 做 JSON merge、行锁＋审计）。
 * 本函数对「新增／改动」的字段逐枚调用；单枚失败不中断其余，失败逐条回给调用方可见呈现（禁静默吞错）。
 * 服务端 upsert 只有「按 key 合并」语义、没有删除通道 ⇒ 被移除的字段如实回报「未生效」，禁假装删成。
 */
async function syncListCustomFields(
  listId: number | string,
  teamId: string,
  nextFields: Array<{ key: string; type: string; options?: string[] }>,
): Promise<string[]> {
  const prev = ((editingList.value?.custom_fields ?? []) as Array<{ key?: unknown; type?: string; options?: unknown[] }>)
    .filter((f) => typeof f.key === 'string')
    .map((f) => normListField({ key: f.key as string, type: f.type, options: f.options }));
  const prevByKey = new Map(prev.map((f) => [f.key, JSON.stringify(f)]));
  const next = nextFields.map(normListField);
  const issues: string[] = [];
  for (const f of next) {
    if (prevByKey.get(f.key) === JSON.stringify(f)) continue;
    // 入参键形＝team_id（契约在册）＋ list_id（registry ACTION_ID_PARAM 实体键 → params.id）
    //   ＋ field（服务端 `body.field || body` 双源兜底的具名形态）；契约 `in` 由 submitTaskSchema
    //   派生、与本 action 真实消费键不符（零运行期消费），故走 post 显式泛型兼容重载。
    try {
      await post<{ list_id: number; custom_fields: unknown[] }>('task.list.customField.upsert', {
        team_id: teamId || undefined,
        list_id: listId,
        field: f,
      });
    } catch (e) {
      issues.push(`字段「${f.key}」同步失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const nextKeys = new Set(next.map((f) => f.key));
  const removed = prev.filter((f) => !nextKeys.has(f.key)).map((f) => f.key);
  if (removed.length) issues.push(`删除的自定义字段未生效（服务端 upsert 通道无删除语义）：${removed.join('、')}`);
  return issues;
}
async function saveList(): Promise<void> {
  const teamId = currentTeamId(); // 全店模式 → 空 = 全局清单通道（服务端按 role.manage 放/拒）
  const name = listForm.value.name.trim();
  if (!name) {
    listFormError.value = '清单名称必填';
    return;
  }
  const members = listForm.value.members
    .filter((m) => m.user_id)
    .map((m) => ({ user_id: m.user_id, role: m.role }));
  const customFields = listForm.value.custom_fields
    .filter((f) => f.key.trim())
    .map((f) => ({
      key: f.key.trim(),
      type: f.type,
      ...((f.type === 'single_select' || f.type === 'multi_select')
        ? { options: f.options.split(/[,，]/).map((s) => s.trim()).filter(Boolean) }
        : {}),
    }));
  // 全局清单不带店：`team_id`／`members` 传 undefined（JSON.stringify 整键丢弃），服务端两通道判据据此走「不覆盖」。
  // ⚠ 两键必须留在对象字面量里：幻影键闸 `tools/survey_contract_in_blast.js --gate` 按字面量枚举实参键，
  //   禁用 `...spread` 组包：那会让这两点从基线身份里消失并生成新身份，拆掉闸的静态可见性。
  try {
    if (editingList.value) {
      await post('task.list.update', {
        team_id: teamId || undefined,
        list_id: editingList.value.id,
        name,
        icon: listForm.value.icon.trim() || undefined,
        members: teamId ? members : undefined,
        // 本载荷不含 `custom_fields`：服务端 updateList（app/services/lib/task-lists.ts）只读 `icon`／`members`。
        // 自定义字段的编辑由下方 syncListCustomFields 逐枚走 `task.list.customField.upsert` 通道落库。
        // ⚠ 同上方体例：其余键保持字面量枚举形态，不得改成 `...spread` 组包。
      });
      const fieldIssues = await syncListCustomFields(editingList.value.id, teamId, customFields);
      if (fieldIssues.length) {
        // 单头已存、字段有未成：弹窗留在原地显式报错（失败可见），底层列表如实刷新反映已落库部分。
        listFormError.value = fieldIssues.join('；');
        await load();
        return;
      }
    } else {
      await post('task.list.create', {
        team_id: teamId || undefined,
        name,
        icon: listForm.value.icon.trim() || undefined,
        members: teamId ? members : undefined,
        custom_fields: customFields,
      });
    }
    listDialogVisible.value = false;
    await load();
  } catch (e) {
    listFormError.value = (e instanceof Error ? e.message : String(e)) || '保存失败';
  }
}
const removeListConfirmOpen = ref(false);
const pendingList = ref<TaskListRow | null>(null);
function removeList(l: TaskListRow): void {
  // 全店模式（删全局清单）同样可发起——通道由 canEditListRow 控，服务端再按 role.manage 兜底
  pendingList.value = l;
  removeListConfirmOpen.value = true;
}
async function confirmRemoveList(): Promise<void> {
  const l = pendingList.value;
  removeListConfirmOpen.value = false;
  if (!l) return;
  const teamId = currentTeamId();
  try {
    await post('task.list.delete', { ...(teamId ? { team_id: teamId } : {}), list_id: l.id });
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

// ---- 查看清单任务 ----
function openListTasks(l: TaskListRow): void {
  viewingList.value = l;
  listTasksVisible.value = true;
  listTaskPage.value = 1;
  void loadListTasks();
}
function onListTaskPage(p: number): void {
  listTaskPage.value = p;
  void loadListTasks();
}
async function loadListTasks(): Promise<void> {
  const teamId = currentTeamId();
  const l = viewingList.value;
  if (!teamId || !l) return;
  try {
    const r = await post('task.list.tasks', {
      team_id: teamId,
      list_id: l.id,
      page: listTaskPage.value,
      page_size: 10,
    });
    listTaskItems.value = r.instances.map(decorateInstance);
    listTaskTotal.value = typeof r.total === 'number' ? r.total : listTaskItems.value.length;
  } catch (e) {
    console.warn(e);
  }
}

watch(() => auth.currentTeamId, () => {
  instPage.value = 1;
  void load();
});

onMounted(load);
</script>
