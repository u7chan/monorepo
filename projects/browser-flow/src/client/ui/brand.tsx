import './brand.css'

export function Brand() {
  return (
    <h1 class="brand">
      <svg width="32" height="32" viewBox="0 0 512 512" aria-hidden="true">
        <rect class="tile" width="512" height="512" rx="114" />
        <g class="flow" fill="none" stroke-width="42">
          <circle cx="154" cy="148" r="42" />
          <path d="M196 148H322A54 54 0 0 1 322 256H190A54 54 0 0 0 190 364H310" />
        </g>
        <rect class="goal" x="300" y="306" width="116" height="116" rx="28" />
      </svg>
      <span>browser-flow</span>
    </h1>
  )
}
