// 目标面板能力。记录里的 actions 是面板动作词汇；同一动作名在不同面板上含义一致。
//   tap     触摸直接点选；对需确认条目先呈现确认层，再 tap 一次即确认。
//   choose  朗读按当前朗读身份选择；不能按名字跳过未朗读的条目。
//   enter   方向键进入折叠分组。
//   next    方向键逐项移动。
//   confirm 独立确认。
//   back    退出。
const DIRECT_ACTIONS = ['tap', 'choose'];
const CONFIRM_ACTIONS = ['confirm', 'tap'];

export function targetProfile(model, target) {
  const actions = model.targetActions.get(target);
  if (!actions) throw new Error(`未知目标面板 ${target}`);
  const depth = model.targetDepth.get(target);
  const direct = DIRECT_ACTIONS.some(a => actions.has(a));
  const sequential = actions.has('next') && actions.has('enter');
  const canConfirm = CONFIRM_ACTIONS.some(a => actions.has(a));
  const canBack = actions.has('back');
  return {
    name: target,
    actions,
    depth,
    direct,
    sequential,
    canConfirm,
    canBack,
    canNavigate: (direct || sequential) && canBack
  };
}
