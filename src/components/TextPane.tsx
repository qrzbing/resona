import { useEffect, useRef } from 'react';
import {
  Compartment,
  EditorState,
  StateEffect,
  StateField,
  type Range,
} from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, redo, undo } from '@codemirror/commands';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { setDiagnostics, lintGutter, type Diagnostic } from '@codemirror/lint';
import { tags } from '@lezer/highlight';
import { AlertCircle, Redo2, Undo2 } from 'lucide-react';
import type {
  ActiveSelection,
  DiagnosticItem,
  EditorMode,
  FollowHandMode,
  ThemeMode,
} from '../types';

interface TextPaneProps {
  value: string;
  editorMode: EditorMode;
  theme: ThemeMode;
  selection: ActiveSelection;
  followHand: FollowHandMode;
  diagnostics: DiagnosticItem[];
  onChange: (nextValue: string) => void;
  onSelectFromText: (offset: number) => void;
}

interface HighlightSpan {
  from: number;
  to: number;
  className: string;
}

const setSyncHighlights = StateEffect.define<HighlightSpan[]>();

const syncHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    decos = decos.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(setSyncHighlights)) {
        const docLen = tr.state.doc.length;
        const ranges: Range<Decoration>[] = [];
        const sorted = [...eff.value]
          .filter((s) => s.from >= 0 && s.to > s.from && s.from < docLen)
          .sort((a, b) => a.from - b.from || a.to - b.to);
        for (const s of sorted) {
          const from = Math.max(0, Math.min(s.from, docLen));
          const to = Math.max(from, Math.min(s.to, docLen));
          if (to > from) {
            ranges.push(Decoration.mark({ class: s.className }).range(from, to));
          }
        }
        return Decoration.set(ranges, true);
      }
    }
    return decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// Lightweight alphaTex StreamLanguage highlighter
const alphaTexLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;

    // Line comments // ...
    if (stream.match('//')) {
      stream.skipToEnd();
      return 'comment';
    }
    // Block comments /* ... */
    if (stream.match(/\/\*[\s\S]*?\*\//)) {
      return 'comment';
    }
    // Strings "..." or '...'
    if (stream.match(/"(?:[^"\\]|\\.)*"/) || stream.match(/'(?:[^'\\]|\\.)*'/)) {
      return 'string';
    }
    // Metadata tags \title, \staff, \ks, \section, ...
    if (stream.match(/\\[a-zA-Z][a-zA-Z0-9_-]*/)) {
      return 'keyword';
    }
    // Duration setter :4, :8, :16
    if (stream.match(/:\d+/)) {
      return 'number';
    }
    // Barline |
    if (stream.eat('|')) {
      return 'separator';
    }
    // Pitch token like C#5, Eb4, Gb6, A4
    if (stream.match(/[A-Ga-g][#b]{0,2}\d/)) {
      return 'variableName';
    }
    // Rest r
    if (stream.match(/\br(?=\b|\.)/)) {
      return 'atom';
    }
    // Duration suffix .4 .8 .16 or multiplier *2
    if (stream.match(/\.\d+/) || stream.match(/\*\d+/)) {
      return 'number';
    }
    // Braces & parens
    if (stream.eat(/[{}()]/)) {
      return 'bracket';
    }
    // Numbers
    if (stream.match(/\d+/)) {
      return 'number';
    }
    // Property identifiers inside {ch, tu, dy, d, ...}
    if (stream.match(/[a-zA-Z_][a-zA-Z0-9_-]*/)) {
      return 'propertyName';
    }
    stream.next();
    return null;
  },
});

const lightHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: '#1D4ED8', fontWeight: '600' },
  { tag: tags.comment, color: '#78716C', fontStyle: 'italic' },
  { tag: tags.string, color: '#047857' },
  { tag: tags.variableName, color: '#1C1917', fontWeight: '600' },
  { tag: tags.number, color: '#B45309' },
  { tag: tags.separator, color: '#DC2626', fontWeight: '700' },
  { tag: tags.bracket, color: '#6D28D9' },
  { tag: tags.propertyName, color: '#0F766E' },
  { tag: tags.atom, color: '#9333EA', fontWeight: '600' },
]);

const darkHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: '#60A5FA', fontWeight: '600' },
  { tag: tags.comment, color: '#64748B', fontStyle: 'italic' },
  { tag: tags.string, color: '#34D399' },
  { tag: tags.variableName, color: '#F1F5F9', fontWeight: '600' },
  { tag: tags.number, color: '#FBBF24' },
  { tag: tags.separator, color: '#F87171', fontWeight: '700' },
  { tag: tags.bracket, color: '#C084FC' },
  { tag: tags.propertyName, color: '#2DD4BF' },
  { tag: tags.atom, color: '#D8B4FE', fontWeight: '600' },
]);

const QUICK_SYMBOLS: Array<{ label: string; insert: string; cursorBack?: number }> = [
  { label: '|', insert: ' | ' },
  { label: ':8', insert: ':8 ' },
  { label: ':4', insert: ':4 ' },
  { label: '.4', insert: '.4 ' },
  { label: '.8', insert: '.8 ' },
  { label: '.2', insert: '.2 ' },
  { label: '.1', insert: '.1 ' },
  { label: '#', insert: '#' },
  { label: 'b', insert: 'b' },
  { label: '()', insert: '()', cursorBack: 1 },
  { label: '{d}', insert: '{d}' },
  { label: '{tu 3}', insert: '{tu 3}' },
  { label: '{ch}', insert: '{ch ""}', cursorBack: 2 },
  { label: 'r.4', insert: 'r.4 ' },
  { label: '\\section', insert: '\\section ("A" "")\n', cursorBack: 3 },
];

export function TextPane({
  value,
  editorMode,
  theme,
  selection,
  followHand,
  diagnostics,
  onChange,
  onSelectFromText,
}: TextPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);

  const editableComp = useRef(new Compartment());
  const contentAttrsComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());

  const editorModeRef = useRef(editorMode);
  editorModeRef.current = editorMode;

  const callbacksRef = useRef({ onChange, onSelectFromText });
  callbacksRef.current = { onChange, onSelectFromText };

  const suppressTextSyncRef = useRef(false);

  // Initialize CodeMirror 6 once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        alphaTexLanguage,
        syncHighlightField,
        lintGutter(),
        EditorView.lineWrapping,
        themeComp.current.of(syntaxHighlighting(theme === 'dark' ? darkHighlight : lightHighlight)),
        editableComp.current.of(EditorView.editable.of(editorMode === 'edit')),
        contentAttrsComp.current.of(
          EditorView.contentAttributes.of(
            editorMode === 'edit'
              ? { autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false' }
              : { inputmode: 'none', readonly: 'true', spellcheck: 'false' },
          ),
        ),
        EditorView.domEventHandlers({
          click(event, view) {
            if (editorModeRef.current !== 'read') return false;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos !== null) {
              callbacksRef.current.onSelectFromText(pos);
            }
            return false;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !suppressTextSyncRef.current) {
            callbacksRef.current.onChange(update.state.doc.toString());
          }
          if (
            update.selectionSet &&
            editorModeRef.current === 'edit' &&
            !suppressTextSyncRef.current
          ) {
            const head = update.state.selection.main.head;
            callbacksRef.current.onSelectFromText(head);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: el });
    viewRef.current = view;

    return () => {
      viewRef.current = null;
      view.destroy();
    };
    // Mount once; updates handled via effects
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external `value` changes (e.g. switching scores or importing)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      suppressTextSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
      suppressTextSyncRef.current = false;
    }
  }, [value]);

  // Update theme highlight style
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeComp.current.reconfigure(
        syntaxHighlighting(theme === 'dark' ? darkHighlight : lightHighlight),
      ),
    });
  }, [theme]);

  // Toggle Read vs Edit mode (controls virtual keyboard behavior)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        editableComp.current.reconfigure(EditorView.editable.of(editorMode === 'edit')),
        contentAttrsComp.current.reconfigure(
          EditorView.contentAttributes.of(
            editorMode === 'edit'
              ? { autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false' }
              : { inputmode: 'none', readonly: 'true', spellcheck: 'false' },
          ),
        ),
      ],
    });
    if (editorMode === 'edit') {
      view.focus();
    } else {
      view.contentDOM.blur();
    }
  }, [editorMode]);

  // Apply AST diagnostics to CodeMirror lint layer
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const docLen = view.state.doc.length;
    const cmDiags: Diagnostic[] = diagnostics
      .filter((d) => d.severity === 'error' || d.severity === 'warning')
      .map((d) => ({
        from: Math.max(0, Math.min(d.from, docLen)),
        to: Math.max(Math.min(d.from, docLen), Math.min(d.to, docLen)),
        severity: d.severity === 'error' ? 'error' : 'warning',
        message: `AT${d.code || ''}: ${d.message}`,
      }));
    view.dispatch(setDiagnostics(view.state, cmDiags));
  }, [diagnostics, value]);

  // Highlight active RH / LH tokens and auto-scroll the followed hand into view
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;

    const spans: HighlightSpan[] = [];
    const seenSpanKeys = new Set<string>();
    const addBeatSpan = (b: { key: string; from: number; to: number; isRest: boolean }, cls: string, hasSiblingNote: boolean) => {
      if (seenSpanKeys.has(b.key)) return;
      if (b.isRest && hasSiblingNote && b.key !== selection.primaryBeatKey) return;
      seenSpanKeys.add(b.key);
      spans.push({ from: b.from, to: b.to, className: cls });
    };

    const rhList = selection.rhBeats.length > 0 ? selection.rhBeats : selection.rhBeat ? [selection.rhBeat] : [];
    const lhList = selection.lhBeats.length > 0 ? selection.lhBeats : selection.lhBeat ? [selection.lhBeat] : [];
    const rhHasNotes = rhList.some((b) => !b.isRest && b.notes.length > 0);
    const lhHasNotes = lhList.some((b) => !b.isRest && b.notes.length > 0);

    for (const b of rhList) addBeatSpan(b, 'cm-sync-rh', rhHasNotes);
    for (const b of lhList) addBeatSpan(b, 'cm-sync-lh', lhHasNotes);
    if (
      selection.primaryNote &&
      selection.primaryBeat &&
      (selection.primaryNote.from !== selection.primaryBeat.from ||
        selection.primaryNote.to !== selection.primaryBeat.to)
    ) {
      spans.push({
        from: selection.primaryNote.from,
        to: selection.primaryNote.to,
        className: 'cm-sync-note',
      });
    }

    // Decide which span to scroll into view (do not fight user typing/cursor in edit mode)
    let scrollTargetOffset: number | null = null;
    if (selection.source !== 'text') {
      if (followHand === 'rh' && selection.rhBeat) {
        scrollTargetOffset = selection.rhBeat.from;
      } else if (followHand === 'lh' && selection.lhBeat) {
        scrollTargetOffset = selection.lhBeat.from;
      } else if (selection.primaryBeat) {
        scrollTargetOffset = selection.primaryBeat.from;
      } else if (selection.rhBeat) {
        scrollTargetOffset = selection.rhBeat.from;
      }
    }

    const docLen = view.state.doc.length;
    const effects: StateEffect<unknown>[] = [setSyncHighlights.of(spans)];
    if (scrollTargetOffset !== null && scrollTargetOffset <= docLen) {
      effects.push(
        EditorView.scrollIntoView(scrollTargetOffset, {
          y: 'center',
          yMargin: 32,
        }),
      );
    }

    view.dispatch({ effects });
  }, [selection, followHand]);

  const insertSnippet = (insert: string, cursorBack = 0) => {
    const view = viewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const nextCursor = from + insert.length - cursorBack;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: nextCursor },
      scrollIntoView: true,
    });
    view.focus();
  };

  const jumpToDiagnostic = (diag: DiagnosticItem) => {
    const view = viewRef.current;
    if (!view) return;
    const pos = Math.max(0, Math.min(diag.from, view.state.doc.length));
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    if (editorMode === 'edit') {
      view.focus();
    }
  };

  const errors = diagnostics.filter((d) => d.severity === 'error');
  const firstError = errors[0] ?? null;

  return (
    <div className={`text-pane ${editorMode === 'edit' ? 'is-editing' : 'is-reading'}`}>
      <div ref={containerRef} className="cm-host" />

      {/* Error banner (clickable to jump to exact line/col) */}
      {firstError && (
        <button
          type="button"
          className="diag-banner"
          onClick={() => jumpToDiagnostic(firstError)}
          title="点击定位到报错行"
        >
          <AlertCircle size={14} />
          <span className="diag-pos">
            第 {firstError.line} 行 第 {firstError.col} 列
          </span>
          <span className="diag-msg">{firstError.message}</span>
          {errors.length > 1 && <span className="diag-count">+{errors.length - 1}</span>}
        </button>
      )}

      {/* Mobile alphaTex quick-symbol toolbar (shown in Edit mode) */}
      {editorMode === 'edit' && (
        <div className="quick-symbol-bar" role="toolbar" aria-label="alphaTex 快捷符号栏">
          <button
            type="button"
            className="sym-btn sym-action"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (viewRef.current) {
                undo(viewRef.current);
                viewRef.current.focus();
              }
            }}
            aria-label="撤销"
          >
            <Undo2 size={15} />
          </button>
          <button
            type="button"
            className="sym-btn sym-action"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (viewRef.current) {
                redo(viewRef.current);
                viewRef.current.focus();
              }
            }}
            aria-label="重做"
          >
            <Redo2 size={15} />
          </button>
          <span className="sym-divider" />
          {QUICK_SYMBOLS.map((sym) => (
            <button
              key={sym.label}
              type="button"
              className="sym-btn"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertSnippet(sym.insert, sym.cursorBack)}
            >
              {sym.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
