const __sDebugBehavior_STag = require('../_s-debug-behavior/index');
const STATUS_TEXT: Record<string, string> = {
  review: '待审核',
  pending: '处理中',
  approved: '已结清',
  rejected: '已驳回',
  overdue: '已逾期',
  warn: '待处理',
  muted: '已归档',
  default: ''
};

Component({
  behaviors: [__sDebugBehavior_STag],
  properties: {
    status: { type: String, value: 'default' },  // review | pending | approved | rejected | overdue | warn | muted | default
    text: { type: String, value: '' }
  },
  data: {
    displayText: ''
  },
  lifetimes: {
    attached() {
      this.updateText();
    }
  },
  observers: {
    'status, text': function() {
      this.updateText();
    }
  },
  methods: {
    updateText() {
      const { status, text } = this.data;
      this.setData({
        displayText: text || STATUS_TEXT[status] || status
      });
    }
  }
});
