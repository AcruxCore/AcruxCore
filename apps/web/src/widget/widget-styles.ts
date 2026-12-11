/**
 * The widget's CSS, scoped to its Shadow DOM so the host page's styles neither reach in nor
 * get overridden. `--acx-accent` and `--acx-on-accent` are set from the embed's colour.
 */
export const WIDGET_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.acx { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; font-size: 14px; line-height: 1.5; color: #1f2328; }
.launcher { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; width: 56px; height: 56px; border: 0; border-radius: 50%;
  background: var(--acx-accent); color: var(--acx-on-accent); cursor: pointer; box-shadow: 0 6px 20px rgba(0,0,0,.25);
  display: flex; align-items: center; justify-content: center; }
.launcher:focus-visible, button:focus-visible, textarea:focus-visible { outline: 2px solid var(--acx-accent); outline-offset: 2px; }
.panel { position: fixed; right: 20px; bottom: 88px; z-index: 2147483000; width: 370px; height: 560px; max-height: calc(100vh - 110px);
  background: #fff; border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.25); display: flex; flex-direction: column; overflow: hidden; }
.panel[hidden] { display: none; }
.head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; background: var(--acx-accent); color: var(--acx-on-accent); }
.head h2 { flex: 1; margin: 0; font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.head button { border: 0; background: transparent; color: inherit; cursor: pointer; padding: 4px; border-radius: 6px; display: flex; }
.head button:hover { background: rgba(255,255,255,.18); }
.log { flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px; background: #f6f7f9; }
.msg { max-width: 85%; padding: 9px 12px; border-radius: 12px; word-wrap: break-word; overflow-wrap: anywhere; }
.msg p { margin: 0 0 8px; } .msg p:last-child { margin-bottom: 0; }
.msg ul, .msg ol { margin: 0 0 8px; padding-left: 20px; }
.msg code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; background: rgba(0,0,0,.06); padding: 1px 4px; border-radius: 4px; }
.msg pre { margin: 6px 0; padding: 8px 10px; background: rgba(0,0,0,.06); border-radius: 6px; overflow-x: auto; white-space: pre; }
.msg pre code { background: none; padding: 0; border-radius: 0; font-size: 12px; }
.msg table { display: block; max-width: 100%; overflow-x: auto; margin: 6px 0; border-collapse: collapse; font-size: 12.5px; overflow-wrap: normal; word-wrap: normal; }
.msg:has(table) { max-width: 100%; }
.msg th, .msg td { border: 1px solid #d0d7de; padding: 4px 6px; text-align: left; vertical-align: top; }
.msg th { background: rgba(0,0,0,.04); font-weight: 600; }
.msg a { color: inherit; text-decoration: underline; }
.bot { align-self: flex-start; background: #fff; border: 1px solid #e3e6ea; }
.user { align-self: flex-end; background: var(--acx-accent); color: var(--acx-on-accent); white-space: pre-wrap; }
.member { align-self: flex-start; display: flex; gap: 8px; align-items: flex-start; background: #fff; border: 1px solid #e3e6ea; }
.avatar { flex: none; width: 24px; height: 24px; border-radius: 50%; background: var(--acx-accent); color: var(--acx-on-accent); font-size: 12px; font-weight: 600; display: flex; align-items: center; justify-content: center; }
.mname { font-size: 12px; font-weight: 600; color: #57606a; }
.mtext { white-space: pre-wrap; }
.event, .waiting { align-self: center; text-align: center; font-size: 12.5px; color: #6e7781; max-width: 90%; overflow-wrap: anywhere; }
.typing { align-self: flex-start; display: flex; gap: 4px; padding: 12px; background: #fff; border: 1px solid #e3e6ea; border-radius: 12px; }
.typing span { width: 6px; height: 6px; border-radius: 50%; background: #8b949e; animation: acx-blink 1.2s infinite; }
.typing span:nth-child(2) { animation-delay: .2s; } .typing span:nth-child(3) { animation-delay: .4s; }
@keyframes acx-blink { 0%, 80%, 100% { opacity: .3; } 40% { opacity: 1; } }
.notice { align-self: stretch; font-size: 13px; color: #9a3412; background: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 8px 10px; }
.fb { align-self: flex-start; max-width: 85%; margin-top: -6px; display: flex; flex-direction: column; gap: 6px; }
.thumbs { display: flex; gap: 2px; }
.thumbs button { border: 0; background: transparent; color: #6e7781; cursor: pointer; padding: 4px; border-radius: 6px; display: flex; }
.thumbs button:hover { background: rgba(0,0,0,.06); color: #1f2328; }
.thumbs button[aria-pressed="true"] { color: var(--acx-accent); background: rgba(0,0,0,.05); }
.fb-form { display: flex; flex-direction: column; gap: 6px; width: 260px; max-width: 100%; }
.fb-form textarea { resize: none; border: 1px solid #d0d7de; border-radius: 8px; padding: 6px 8px; font: inherit; font-size: 13px; color: inherit; background: #fff; }
.fb-form button { align-self: flex-start; border: 1px solid #d0d7de; border-radius: 8px; padding: 4px 10px; background: #fff; color: #1f2328; font: inherit; font-size: 13px; cursor: pointer; }
.fb-form button:disabled { opacity: .5; cursor: not-allowed; }
.fb-note { margin: 0; font-size: 12.5px; color: #57606a; }
.fb-error { color: #9a3412; }
.form { display: flex; gap: 8px; padding: 10px; border-top: 1px solid #e3e6ea; background: #fff; }
.form textarea { flex: 1; resize: none; border: 1px solid #d0d7de; border-radius: 10px; padding: 8px 10px; font: inherit; color: inherit; max-height: 110px; min-height: 38px; }
.form button { border: 0; border-radius: 10px; padding: 0 14px; background: var(--acx-accent); color: var(--acx-on-accent); font: inherit; font-weight: 600; cursor: pointer; }
.form button:disabled { opacity: .5; cursor: not-allowed; }
.foot { text-align: center; font-size: 11.5px; padding: 0 0 8px; background: #fff; color: #6e7781; }
.foot a { color: inherit; }
@media (max-width: 480px) {
  .panel { inset: 0; width: 100%; height: 100%; max-height: none; border-radius: 0; }
  /* The open chat fills the screen, where the launcher would sit on the Send button and
     catch its taps; the header's close button closes the chat instead. */
  .launcher[aria-expanded="true"] { display: none; }
}
`;
