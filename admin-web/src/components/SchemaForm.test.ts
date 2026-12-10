// SchemaForm 回归测试：reka-ui SelectItem 禁止空字符串 value（空串保留给「清空选择」语义）。
// 表单编辑器「＋ 选项」先产出 { label:'', value:'' } 占位行，实时预览原样透传会崩掉整个编辑弹窗。
// 守卫：renderableOptions 过滤空值选项（0 值合法保留）；multi_select 内联分支同样只渲染非空选项。
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import SchemaForm from './SchemaForm.vue';
import { renderableOptions } from './schema-form-types';

describe('renderableOptions', () => {
  it('过滤空字符串/undefined/null value 的占位选项', () => {
    const rule = {
      options: [
        { label: 'A', value: 'a' },
        { label: '', value: '' },        // 编辑器「＋ 选项」占位行
        { label: 'B', value: undefined } as unknown as { label: string; value: string },
        { label: 'C', value: null } as unknown as { label: string; value: string },
      ],
    };
    expect(renderableOptions(rule)).toEqual([{ label: 'A', value: 'a' }]);
  });

  it('数字 0 是合法选项值，必须保留', () => {
    const rule = { options: [{ label: '零', value: 0 }, { label: '', value: '' }] };
    expect(renderableOptions(rule)).toEqual([{ label: '零', value: 0 }]);
  });

  it('options 缺省返回空数组', () => {
    expect(renderableOptions({})).toEqual([]);
  });
});

describe('SchemaForm 挂载冒烟（脏选项不崩）', () => {
  it('single_select 含空 value 选项时正常挂载，multi_select 不渲染空选项', () => {
    const rules = [
      {
        field: 'size', title: '尺码', type: 'single_select' as const,
        options: [{ label: 'S', value: 's' }, { label: '', value: '' }],
      },
      {
        field: 'tags', title: '标签', type: 'multi_select' as const,
        options: [{ label: '新', value: 'new' }, { label: '', value: '' }],
      },
    ];
    const wrapper = mount(SchemaForm, { props: { rules, modelValue: {} } });
    // multi_select 内联渲染：空占位选项不得产生勾选行（label span 为空即占位行）
    const labels = wrapper.findAll('span').map((w) => w.text());
    expect(labels).toContain('新');
    expect(labels).not.toContain('');
    wrapper.unmount();
  });
});
