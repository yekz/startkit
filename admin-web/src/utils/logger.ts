// 后台共享 logger 单例（包模块消费迁移）
// 消费 @app/common 的 createLogger：分级日志 + 未来可注入 error 上报 hook（后端 error-log）。
// 用法：import { logger } from '@/utils/logger'; logger.warn('xxx', e);
import * as common from '@app/common';
const { createLogger } = common;

export const logger = createLogger('admin');
