import { Prec, StateEffect, type Extension } from "@codemirror/state";
import { searchPanelOpen } from "@codemirror/search";
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";

const COMPLETION_DELAY = 130;
const WIDGET_CLASS = "cm-vand-inline-completion";
const setSuffix = StateEffect.define<string | null>();

class CompletionWidget extends WidgetType {
  constructor(readonly suffix: string) { super(); }

  eq(other: CompletionWidget) { return this.suffix === other.suffix; }

  toDOM(view: EditorView) {
    const span = view.dom.ownerDocument.createElement("span");
    span.className = WIDGET_CLASS;
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.suffix;
    return span;
  }
}

const completionTheme = EditorView.baseTheme({
  ["." + WIDGET_CLASS]: {
    color: "var(--color-text-tertiary, #808080)",
    pointerEvents: "none",
    userSelect: "none",
    unicodeBidi: "isolate",
  },
  ["&:not(.cm-focused) ." + WIDGET_CLASS]: { display: "none" },
});

function canSuggest(view: EditorView): boolean {
  const { state } = view;
  return view.hasFocus && !view.compositionStarted && !state.readOnly &&
    state.facet(EditorView.editable) && !searchPanelOpen(state) &&
    state.selection.ranges.length === 1 && state.selection.main.empty;
}

export function createInlineCompletion(
  resolveSuffix: (view: EditorView) => string | null,
  hasAppShortcut: (event: KeyboardEvent) => boolean = () => false,
): Extension {
  const plugin = ViewPlugin.fromClass(class {
    suffix: string | null = null;
    decorations = Decoration.none;
    private timer: ReturnType<typeof setTimeout> | undefined;

    update(update: ViewUpdate) {
      const { view, transactions } = update;
      if (update.docChanged || update.selectionSet || update.focusChanged || !canSuggest(view)) {
        this.cancel();
        this.show(view, null);
      }
      for (const transaction of transactions) {
        for (const effect of transaction.effects) {
          if (effect.is(setSuffix)) this.show(view, canSuggest(view) ? effect.value : null);
        }
      }
      if (!update.docChanged || !canSuggest(view) || !transactions.some((transaction) =>
        transaction.isUserEvent("input.type") && !transaction.isUserEvent("input.type.compose"),
      )) return;

      this.timer = setTimeout(() => {
        this.timer = undefined;
        if (!canSuggest(view)) return;
        const suffix = resolveSuffix(view);
        if (suffix) view.dispatch({ effects: setSuffix.of(suffix) });
      }, COMPLETION_DELAY);
    }

    private show(view: EditorView, suffix: string | null) {
      if (this.suffix === suffix) return;
      this.suffix = suffix;
      this.decorations = suffix ? Decoration.set([
        Decoration.widget({ widget: new CompletionWidget(suffix), side: 1 }).range(view.state.selection.main.head),
      ]) : Decoration.none;
    }

    cancel() {
      clearTimeout(this.timer);
      this.timer = undefined;
    }

    destroy() { this.cancel(); }
  }, { decorations: (value) => value.decorations });

  return [
    plugin,
    completionTheme,
    EditorView.domEventObservers({
      compositionstart(_event, view) {
        const value = view.plugin(plugin);
        value?.cancel();
        if (value?.suffix) view.dispatch({ effects: setSuffix.of(null) });
      },
    }),
    // Search and the existing completion panel get their usual key handling first.
    Prec.low(EditorView.domEventHandlers({
      keydown(event, view) {
        if (event.isComposing || event.keyCode === 229 || event.repeat ||
          event.ctrlKey || event.metaKey || event.shiftKey) return false;
        const accept = event.altKey && event.key === "Enter";
        const dismiss = !event.altKey && event.key === "Escape";
        if (!accept && !dismiss) return false;
        const value = view.plugin(plugin);
        if (dismiss) value?.cancel();
        const suffix = value?.suffix;
        if (!suffix || !canSuggest(view) || hasAppShortcut(event)) return false;
        if (accept) {
          const pos = view.state.selection.main.head;
          view.dispatch({
            changes: { from: pos, insert: suffix },
            selection: { anchor: pos + suffix.length },
            userEvent: "input.complete",
            scrollIntoView: true,
          });
        } else {
          view.dispatch({ effects: setSuffix.of(null) });
        }
        return true;
      },
    })),
  ];
}
