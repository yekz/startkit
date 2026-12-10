// 101_drop_ai_corrections.ts
// ai_corrections 整档摘除的存量库增量腿。
// 该集合运行期零写入腿（纠错 action 已下线），canon 已删集合与关系，100_init 基线随 canon
// 重编后不再建此表。100 已在存量库（含生产）执行过且不会重跑，故由本增量在已应用库上摘表。
// up 用 DROP TABLE IF EXISTS：fresh 库（100 已不建此表）重放为 no-op，存量库则真正摘除。
import { BaseSchema } from '@adonisjs/lucid/schema'

export default class DropAiCorrections extends BaseSchema {
  override async up() {
    await this.db.rawQuery('DROP TABLE IF EXISTS `ai_corrections`')
  }

  override async down() {
    // 回滚只恢复表结构（摘表即丢数据，行数据不可恢复）；列定义对齐摘除前的 canon 口径。
    await this.db.rawQuery(
      `CREATE TABLE IF NOT EXISTS \`ai_corrections\` (
        \`id\` int unsigned NOT NULL AUTO_INCREMENT,
        \`team_id\` int unsigned NOT NULL,
        \`raw\` text,
        \`corrected\` text,
        \`model\` varchar(255),
        \`created_at\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        CONSTRAINT \`ai_corrections_team_id_foreign\` FOREIGN KEY (\`team_id\`) REFERENCES \`teams\` (\`id\`)
      )`,
    )
  }
}