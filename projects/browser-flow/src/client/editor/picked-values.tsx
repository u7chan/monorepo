import { inputValue } from '../ui/input-value'
import { Button } from '../ui/button'
import { SortHandle } from '../ui/sort-handle'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  group,
  isPickable,
  isListPick,
  picks,
  repicking,
  take,
  taking,
  type Pick,
} from './steps-store'
import { movePick, removePick, renamePick, toggleRepicking } from './picks-store'
import { repeatedNames, sameGroupSteps } from './flow-content'
import { Choices } from '../ui/choices'
import { ListValue } from './list-value'
import './picked-values.css'
import { ResultPreview } from './result-preview'

function TakenText({ text }: { text: Pick['text'] }) {
  if (text === undefined) return null
  if (text === null) return <span class="missing">取れません</span>
  return (
    <span class="text">
      <mark>{text}</mark>
    </span>
  )
}

function PickedValue({ pick, index }: { pick: Pick; index: number }) {
  const { name, text } = pick
  const input = useInitialFocus(!name)
  const choosing = repicking.value === index
  const taken = isPickable() ? text : undefined
  return (
    <div class="value" data-sortable>
      <div class="named">
        {picks.value.length > 1 && (
          <SortHandle
            label={`値「${name || '名前なし'}」`}
            at={index}
            count={picks.value.length}
            move={(to) => movePick(index, to)}
          />
        )}
        <input
          ref={input}
          class="field"
          aria-label={taken ? `「${taken}」の名前` : '値の名前'}
          placeholder="名前"
          value={name}
          onInput={(event: Event) => renamePick(index, inputValue(event))}
        />
      </div>
      <TakenText text={taken} />
      <span class="actions">
        {isPickable() && (
          <span class="repick">
            <Button look="quiet" onClick={() => toggleRepicking(index)}>
              {choosing ? 'やめる' : '選び直す'}
            </Button>
          </span>
        )}
        <Button look="quiet" onClick={() => removePick(index)}>
          外す
        </Button>
      </span>
    </div>
  )
}

function TakingChoices() {
  const isValue = taking.value.kind === 'value'
  return (
    <div class="taking">
      <Choices
        label="取得するもの"
        choices={[
          { label: '1 つの値', isChosen: isValue, choose: () => take({ kind: 'value' }) },
          {
            label: '一覧',
            isChosen: !isValue,
            choose: () => take({ kind: 'range', pick: null }),
          },
        ]}
      />
      <p>{takingHint()}</p>
    </div>
  )
}

function takingHint(): string {
  if (taking.value.kind === 'value') return '写真の文字や画像を選ぶと、ここに加わります'
  return taking.value.kind === 'range'
    ? '① 写真で、1 件分の枠を選びます'
    : '② 枠の中で、取得する文字や画像を選びます'
}

function GroupKey({ name }: { name: string }) {
  const input = useInitialFocus(!name)
  const others = sameGroupSteps()
  return (
    <div class="group-key">
      <label for="group-key">キー</label>
      <input
        id="group-key"
        ref={input}
        class="field"
        placeholder="例: user"
        value={name}
        onInput={(event: Event) => {
          group.value = inputValue(event)
        }}
      />
      {others.length > 0 && <p>手順 {others.join('、')} の値と、同じオブジェクトにまとめます</p>}
    </div>
  )
}

function ReturnShape() {
  const name = group.value
  const repeated = repeatedNames()
  return (
    <div class="shape">
      <Choices
        label="返す形"
        choices={[
          {
            label: 'そのまま',
            isChosen: name === undefined,
            choose: () => {
              group.value = undefined
            },
          },
          {
            label: 'オブジェクト',
            isChosen: name !== undefined,
            choose: () => {
              group.value = ''
            },
          },
        ]}
      />
      {name !== undefined && <GroupKey name={name} />}
      <div role="status">
        {repeated.length > 0 && (
          <p class="missing">
            {repeated.map((key) => `「${key}」`).join('')}が重なっています。名前を変えてください
          </p>
        )}
      </div>
    </div>
  )
}

export function PickedValues() {
  return (
    <div class="picked-values">
      {isPickable() && <TakingChoices />}
      {picks.value.length > 0 && (
        <div class="picks">
          {picks.value.map((pick, index) =>
            isListPick(pick) ? (
              <ListValue key={index} pick={pick} index={index} />
            ) : (
              <PickedValue key={index} pick={pick} index={index} />
            ),
          )}
        </div>
      )}
      {!isPickable() && !picks.value.length && (
        <p>画面を出したあと、写真の文字や画像を選ぶと、ここに加わります</p>
      )}
      {picks.value.length > 0 && <ReturnShape />}
      <ResultPreview />
    </div>
  )
}
