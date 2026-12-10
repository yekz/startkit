import type { VariantProps } from 'class-variance-authority'
import { cva } from 'class-variance-authority'

export { default as Tabs } from './Tabs.vue'
export { default as TabsContent } from './TabsContent.vue'
export { default as TabsList } from './TabsList.vue'
export { default as TabsTrigger } from './TabsTrigger.vue'

export const tabsListVariants = cva(
  'rounded-(--style-elem-radius) p-0.75 data-[variant=line]:rounded-(--style-elem-radius) group/tabs-list inline-flex w-fit items-center justify-center text-muted-foreground group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col mb-4',
  {
    variants: {
      variant: {
        //  方案A联动：main 已铺 bg-muted 灰底，默认变体由 bg-muted 灰条改为 bg-background 白条
        // （浮在灰底上浮出）+ 细边框；选中态在 TabsTrigger 反转 bg-muted 灰块（原 bg-background 白块）
        default: 'bg-background border border-border',
        line: 'gap-1 bg-transparent',
      },
// size 档位（对齐 Input / SelectTrigger / Button），高度走 --ctl-* 令牌单源并随 --style-scale 缩放。
      // 高度权威在 TabsList——TabsTrigger 自身无高度（h-[calc(100%-1px)] 随列表填充），故 size 只落此处；
      // 仅横向生效，纵向布局仍 h-fit（见 docs/design/管理后台/视觉规范.md §3.5）。
      size: {
        default: 'group-data-horizontal/tabs:h-(--ctl-h)',
        sm: 'group-data-horizontal/tabs:h-(--ctl-sm)',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export type TabsListVariants = VariantProps<typeof tabsListVariants>
