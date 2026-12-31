export const TICKET_COMMAND_NAME = "ticket";
export const RECURRING_COMMAND_NAME = "recurring-ticket";
export const RECURRING_LIST_COMMAND_NAME = "recurring-ticket-list";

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
  commandDescription: "定期チケットを登録します",
  listCommandDescription: "登録済みの定期チケットを表示・削除します",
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
  formTitle: "定期チケットの登録",
  projectLabel: "プロジェクト",
  subjectLabel: "チケット名",
  scheduleLabel: "周期",
  daily: "毎日",
  weekly: (dayOfWeek: string) => `毎週${dayOfWeek}曜`,
  monthly: "毎月",
  dayOfMonthLabel: "日（周期が毎月のときだけ）",
  dayOfMonthDescription: "1〜31 で入力してください。月の日数を超える日は、その月の末日に作成します。",
  hourLabel: "時刻",
  hourOption: (hour: number) => `${hour}:00`,
  retry: "入力し直す",
  inputErrors: {
    project: "選択したプロジェクトが見つかりませんでした。プロジェクトを選び直してください。",
    subject: "チケット名を 1〜255 文字で、改行を含めずに入力してください。",
    schedule: "周期を選択してください。",
    dayOfMonthRequired: "周期が毎月のときは、日を 1〜31 で入力してください。",
    dayOfMonthInvalid: "日は 1〜31 の数字で入力してください。",
    dayOfMonthUnexpected: "日は周期が毎月のときだけ入力してください。周期を確認するか、日を空欄にしてください。",
    hour: "時刻を選択してください。",
  },
  registered: (id: number, entry: string) => `定期チケット #${id} を登録しました。\n${entry}`,
  full: (max: number) => `定期チケットは ${max} 件まで登録できます。不要な定期チケットを削除してから追加してください。`,
  listUnavailable: `定期チケットを表示できませんでした。${contactAdmin}`,
  formUnavailable: `登録フォームを表示できませんでした。時間をおいてから再度お試しください。${contactAdminIfPersistent}`,
  noProjects: `選択できるプロジェクトが存在しません。${contactAdmin}`,
  tooManyProjects: (max: number) =>
    `選択できるプロジェクトが ${max} 件を超えているため、登録フォームを表示できません。${contactAdmin}`,
  formBusy: `定期チケットの登録が混み合っています。時間をおいてから再度お試しください。${contactAdminIfPersistent}`,
  invalidForm: `このフォームは使用できません。${recurringCommand} を実行し、再度お試しください。${contactAdminIfPersistent}`,
  registrationFailed: `定期チケットを登録できませんでした。${contactAdmin}`,
  operationFailed: `定期チケットを操作できませんでした。${contactAdmin}`,
};

export const dueNotificationMessages = {
  heading: (count: number) => `**期日が近いチケット（${count} 件）**`,
  overdue: "### 期日超過",
  today: (date: string) => `### 今日（${date}）`,
  tomorrow: (date: string) => `### 明日（${date}）`,
  later: (days: number, date: string) => `### ${days} 日後（${date}）`,
  entry: (id: number, subject: string, projectName: string, assignee: string, dueDate: string) =>
    `- [#${id}] ${subject}（${projectName}）担当: ${assignee} ／ 期日 ${dueDate}`,
  unassigned: "未割り当て",
  more: (count: number, url: string) => `ほか ${count} 件: <${url}>`,
};

export const logMessages = {
  configLoaded: "起動設定を読み込みました。",
  configLoadFailed: "設定の読み込みに失敗しました。",
  operationFailed: "チケット作成中に問題が発生しました。",
  replyFailed: "結果を表示できませんでした。",
  discordError: "Discord Bot の動作中に問題が発生しました。",
  ready: `/${TICKET_COMMAND_NAME}、/${RECURRING_COMMAND_NAME}、/${RECURRING_LIST_COMMAND_NAME} の受付を開始しました。`,
  registrationFailed: `Discord サーバーにコマンドを登録できませんでした。Bot の追加先と DISCORD_GUILD_ID の設定を確認してください。`,
  databaseUnavailable:
    "データベースの recurring_issue テーブルを読めませんでした。DB_ で始まる環境変数の設定と、Flyway のマイグレーションが適用済みかを確認してください。",
  dueNotificationDatabaseUnavailable:
    "データベースの due_notification テーブルを読めませんでした。Flyway のマイグレーションが適用済みかを確認してください。",
  dueNotificationStarted: "期日が近いチケットの通知を開始しました。",
  dueNotificationSent: "期日が近いチケットを通知しました。",
  dueNotificationEmpty: "期日が近いチケットがないため、今日の通知は送りません。",
  dueNotificationRetrying: "期日が近いチケットを通知できませんでした。あとで再度試します。",
  dueNotificationAbandoned:
    "今日の期日が近いチケットの通知を打ち切りました。通知先チャンネルと Bot の権限、Redmine への接続を確認してください。",
  dueNotificationFailed: "期日が近いチケットの通知の処理中に問題が発生しました。",
  connectionFailed: "Discord に接続できませんでした。Bot トークンとネットワーク接続を確認してください。",
  projectLoadFailed: "プロジェクト取得に失敗しました。",
  ticketCreated: "チケットを作成しました。",
  ticketCreationFailed: "チケットの作成に失敗しました。",
  recurringOperationFailed: "定期チケットの操作中に問題が発生しました。",
  recurringFormUnavailable: "定期チケットの登録フォームに必要な情報を取得できませんでした。",
  recurringIssueRegistered: "定期チケットを登録しました。",
  recurringIssueDeleted: "定期チケットを削除しました。",
  recurringIssueCreated: "定期チケットからチケットを作成しました。",
  recurringIssueFound: "定期チケットのチケットが既に作成されていたため、作成済みとして記録しました。",
  recurringIssueRejected: "Redmine が定期チケットからのチケット作成を拒否しました。この回は作成しません。",
  recurringIssueRetrying:
    "定期チケットからのチケット作成に失敗した可能性があります。作成済みか確認したうえで、あとで再度試します。",
  recurringIssueAbandoned: "定期チケットのこの回の作成を打ち切りました。",
  recurringIssueFailed: "定期チケットの処理中に問題が発生しました。",
  recurringIssueInvalid:
    "読み取れない定期チケットがあるため、処理から除外しました。データベースの値を確認してください。",
  shutdown: "終了します。",
};
