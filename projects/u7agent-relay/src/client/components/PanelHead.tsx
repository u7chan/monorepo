import { Icon } from "./Icon";

export function PanelHead(props: {
  title: string;
  description: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div class="panel-head">
      <div>
        <h1>{props.title}</h1>
        <p class="muted">{props.description}</p>
      </div>
      {props.action ? (
        <button class="button primary panel-action" type="button" onClick={props.action.onClick}>
          <Icon name="plus" />
          {props.action.label}
        </button>
      ) : null}
    </div>
  );
}
