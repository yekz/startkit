const __sDebugBehavior_SPageIntro = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SPageIntro],
  properties: {
    title: { type: String, value: '' },
    desc: { type: String, value: '' },
    variant: { type: String, value: '' }  // '' | compact | black
  }
});
