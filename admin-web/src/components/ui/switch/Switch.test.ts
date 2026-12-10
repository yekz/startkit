// Switch 组件双协议测试
// 守卫背景：Switch 将 reka 原生 modelValue 与组件层 checked 桥接（#47）。
// 曾因 `checked` 为 Boolean prop 未传时 Vue 兜底为 false，`rootModelValue` 的
// `props.checked !== undefined` 恒成立 → `:model-value` 被 checked=false 压制，
// 系统配置中心全部 boolean 开关恒显关闭、点击无效（回归点）。
// 本测试锁定两种协议的「显示态 + 点击回写」，防止复发。
import { describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';

import Switch from './Switch.vue';

function sw(wrapper: VueWrapper): ReturnType<VueWrapper['findAll']>[number] {
  const list = wrapper.findAll('[data-slot="switch"]');
  const [first] = list;
  if (!first) throw new Error('switch 未渲染');
  return first;
}

function stateOf(wrapper: VueWrapper): string | undefined {
  return sw(wrapper).attributes('data-state');
}

describe('Switch 双协议（modelValue / checked）', () => {
  it('modelValue=true → 显示 checked', () => {
    const wrapper = mount(Switch, { props: { modelValue: true } });
    expect(stateOf(wrapper)).toBe('checked');
  });

  it('modelValue=false → 显示 unchecked', () => {
    const wrapper = mount(Switch, { props: { modelValue: false } });
    expect(stateOf(wrapper)).toBe('unchecked');
  });

  it('modelValue 由 false 变 true → 显示跟随为 checked', async () => {
    const wrapper = mount(Switch, { props: { modelValue: false } });
    await wrapper.setProps({ modelValue: true });
    expect(stateOf(wrapper)).toBe('checked');
  });

  it('点击（modelValue=false）→ emits update:modelValue(true)', async () => {
    const wrapper = mount(Switch, { props: { modelValue: false } });
    await sw(wrapper).trigger('click');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([true]);
  });

  it('点击（modelValue=true）→ emits update:modelValue(false)', async () => {
    const wrapper = mount(Switch, { props: { modelValue: true } });
    await sw(wrapper).trigger('click');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false]);
  });

  it('checked 协议不回归：checked=true → 显示 checked', () => {
    const wrapper = mount(Switch, { props: { checked: true } });
    expect(stateOf(wrapper)).toBe('checked');
  });

  it('checked 协议不回归：点击（checked=true）→ emits update:checked(false)', async () => {
    const wrapper = mount(Switch, { props: { checked: true } });
    await sw(wrapper).trigger('click');
    expect(wrapper.emitted('update:checked')?.at(-1)).toEqual([false]);
  });

  it('checked 协议不回归：checked=false 且点击 → emits update:checked(true)', async () => {
    const wrapper = mount(Switch, { props: { checked: false } });
    expect(stateOf(wrapper)).toBe('unchecked');
    await sw(wrapper).trigger('click');
    expect(wrapper.emitted('update:checked')?.at(-1)).toEqual([true]);
  });

  it('modelValue 协议不 emit 多余的 update:checked', async () => {
    const wrapper = mount(Switch, { props: { modelValue: false } });
    await sw(wrapper).trigger('click');
    expect(wrapper.emitted('update:checked')).toBeUndefined();
  });
});