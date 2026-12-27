export const TICKET_COMMAND_NAME = "ticket";
export const RECURRING_COMMAND_NAME = "recurring-ticket";

const ticketCommand = `\`/${TICKET_COMMAND_NAME}\``;
const recurringCommand = `\`/${RECURRING_COMMAND_NAME}\``;
const contactAdmin = "サーバーの管理者にお問い合わせください。";
const contactAdminIfPersistent = `同じ問題が続く場合は、${contactAdmin}`;
const reopenForm = `${ticketCommand} を実行し、再度お試しください。`;
const checkRedmine = `Redmine でチケットが作成されていることを確認してください。確認できない場合は、${contactAdmin}`;

export const ticketMessages = {
  commandDescription: "チケットを作成します",
  formTitle: "チケットの作成",
  subjectLabel: "チケット名",
  previousPage: "前へ",
  nextPage: "次へ",
  selectProject: "起票するプロジェクトを選択してください。",
  selectProjectPage: (page: number, pageCount: number) =>
    `起票するプロジェクトを選択してください（${page}/${pageCount} ページ）。`,
  projectListUnavailable: `プロジェクト一覧を表示できませんでした。${contactAdmin}`,
  noProjects: `選択できるプロジェクトが存在しません。${contactAdmin}`,
  invalidForm: `このフォームは使用できません。${reopenForm}${contactAdminIfPersistent}`,
  formBusy: `チケットの作成が混み合っています。時間をおいてから ${ticketCommand} を実行しお試しください。${contactAdminIfPersistent}`,
  invalidSubject: (maxLength: number) =>
    `${ticketCommand} を実行し、チケット名を 1〜${maxLength} 文字で入力してください。`,
  created: (id: number, url: string) => `チケット #${id} を作成しました。\n<${url}>`,
  continueCreating: "続けて作成",
  creationFailed: `チケットの作成に失敗しました。${contactAdmin}`,
  creationUncertain: `チケットの作成に失敗した可能性があります。${checkRedmine}`,
  resultUnavailable: `チケット作成の結果を表示できませんでした。${checkRedmine}`,
};

export const recurringMessages = {
  commandDescription: "定期チケットを管理します",
  listHeading: (count: number, max: number, timeZone: string) =>
    `定期チケット（${count}/${max} 件、時刻は ${timeZone}）`,
  more: (count: number) => `ほか ${count} 件（削除メニューから確認できます）`,
  empty: "登録されている定期チケットはありません。",
  entry: (id: number, subject: string, projectName: string, schedule: string, nextAt: string) =>
    `- #${id} ${subject}\n  ${projectName} ／ ${schedule} ／ 次回 ${nextAt}`,
  add: "追加",
  deletePlaceholder: "削除する定期チケットを選択",
  confirmDelete: (entry: string) => `次の定期チケットを削除しますか？\n${entry}`,
  delete: "削除",
  cancel: "キャンセル",
  deleted: (id: number) => `定期チケット #${id} を削除しました。`,
  alreadyDeleted: "この定期チケットは既に削除されています。",
  selectProject: "定期チケットを起票するプロジェクトを選択してください。",
  selectProjectPage: (page: number, pageCount: number) =>
    `定期チケットを起票するプロジェクトを選択してください（${page}/${pageCount} ページ）。`,
  selectFrequency: (projectName: string) => `${projectName} に起票する周期を選択してください。`,
  frequencies: { DAILY: "毎日", WEEKLY: "毎週", MONTHLY: "毎月" },
  formTitle: (frequency: string) => `定期チケットの登録（${frequency}）`,
  subjectLabel: "チケット名",
  dayOfWeekLabel: "曜日",
  dayOfMonthLabel: "日",
  dayOfMonthDescription: "1〜31 で入力してください。月の日数を超える日は、その月の末日に作成します。",
  hourLabel: "時刻",
  hourOption: (hour: number) => `${hour}:00`,
  registered: (id: number, entry: string) => `定期チケット #${id} を登録しました。\n${entry}`,
  full: (max: number) => `定期チケットは ${max} 件まで登録できます。不要な定期チケットを削除してから追加してください。`,
  listUnavailable: `定期チケットを表示できませんでした。${contactAdmin}`,
  projectListUnavailable: `プロジェクト一覧を表示できませんでした。${contactAdmin}`,
  noProjects: `選択できるプロジェクトが存在しません。${contactAdmin}`,
  formBusy: `定期チケットの登録が混み合っています。時間をおいてから ${recurringCommand} を実行しお試しください。${contactAdminIfPersistent}`,
  invalidForm: `このフォームは使用できません。${recurringCommand} を実行し、再度お試しください。${contactAdminIfPersistent}`,
  invalidInput: (maxLength: number) =>
    `${recurringCommand} を実行し、チケット名を 1〜${maxLength} 文字で、日を 1〜31 の数字で入力してください。`,
  registrationFailed: `定期チケットを登録できませんでした。${contactAdmin}`,
  operationFailed: `定期チケットを操作できませんでした。${contactAdmin}`,
};

export const logMessages = {
  configLoaded: "起動設定を読み込みました。",
  configLoadFailed: "設定の読み込みに失敗しました。",
  operationFailed: "チケット作成中に問題が発生しました。",
  replyFailed: "結果を表示できませんでした。",
  discordError: "Discord Bot の動作中に問題が発生しました。",
  ready: `/${TICKET_COMMAND_NAME} と /${RECURRING_COMMAND_NAME} の受付を開始しました。`,
  registrationFailed: `Discord サーバーにコマンドを登録できませんでした。Bot の追加先と DISCORD_GUILD_ID の設定を確認してください。`,
  databaseUnavailable:
    "データベースの recurring_issue テーブルを読めませんでした。DB_ で始まる環境変数の設定と、Flyway のマイグレーションが適用済みかを確認してください。",
  connectionFailed: "Discord に接続できませんでした。Bot トークンとネットワーク接続を確認してください。",
  projectLoadFailed: "プロジェクト取得に失敗しました。",
  ticketCreated: "チケットを作成しました。",
  ticketCreationFailed: "チケットの作成に失敗しました。",
  recurringOperationFailed: "定期チケットの操作中に問題が発生しました。",
  recurringIssueRegistered: "定期チケットを登録しました。",
  recurringIssueDeleted: "定期チケットを削除しました。",
  recurringIssueCreated: "定期チケットからチケットを作成しました。",
  recurringIssueRejected: "Redmine が定期チケットからのチケット作成を拒否しました。この回は作成しません。",
  recurringIssueUncertain: "定期チケットからのチケット作成に失敗した可能性があります。次の確認時に再度作成します。",
  recurringIssueFailed: "定期チケットの処理中に問題が発生しました。",
  recurringIssueInvalid:
    "読み取れない定期チケットがあるため、処理から除外しました。データベースの値を確認してください。",
  shutdown: "終了します。",
};
