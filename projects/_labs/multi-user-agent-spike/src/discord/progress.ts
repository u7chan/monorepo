export interface StatusMessage {
  edit(text: string): Promise<unknown>
  delete(): Promise<unknown>
}

/** 処理の状況を 1 つの投稿で表し、終わったら消す。表示に失敗しても、処理は続ける */
export class Progress {
  private readonly since = Math.floor(Date.now() / 1000)
  private message: StatusMessage | null = null
  private latest = ""
  private shown = ""
  private finished = false
  private worker: Promise<void> | null = null

  constructor(
    private readonly thread: { send(text: string): Promise<StatusMessage> },
    private readonly intervalMs = 1500,
  ) {}

  show(text: string) {
    this.latest = `${text}（開始: <t:${this.since}:R>）`
    this.worker ??= this.work()
  }

  async finish() {
    this.finished = true
    await this.worker
    await this.message?.delete().catch(() => {})
  }

  // 変化のたびに編集すると Discord の回数制限にかかるため、間隔をあけて最新だけを送る。
  private async work() {
    while (!this.finished && this.shown !== this.latest) {
      const text = this.latest
      if (this.message) await this.message.edit(text).catch(() => {})
      else this.message = await this.thread.send(text).catch(() => null)
      this.shown = text
      const until = Date.now() + this.intervalMs
      while (!this.finished && Date.now() < until) await Bun.sleep(50)
    }
    this.worker = null
  }
}
