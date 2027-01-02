import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { Plus, X } from "lucide-react";
import type { MediaGroup } from "./catalog";
import { Context, Preview } from "./Nodes";
import { inputs, type Asset, type Board, type Job, type Tile } from "./studio";
import {
  batchModels, MAX_BATCH_JOBS, MAX_BATCH_PROMPT_LENGTH, preflightBatch, runBatch,
  type BatchDraft, type BatchPlan, type BatchResult,
} from "./batch-core";
import "./batch.copy";
import "./batch.css";

type BatchProps = { node: Tile; board: Board; groups: MediaGroup[]; groupId: number; assets: Asset[]; close: () => void };
type Progress = { status: BatchResult["status"] | "running"; completed: number };

function initialModels(group: MediaGroup | undefined, node: Tile, referenceCount: number) {
  const models = batchModels(group, node.data.kind);
  if (node.data.model) return models.some(model => model.id === node.data.model) ? [node.data.model] : [];
  const preferred = node.data.kind === "image" ? "gpt-image-2-1k" : "grok-imagine-video";
  const matching = models.filter(model => model.minRefs <= referenceCount && Math.min(4, model.maxRefs) >= referenceCount);
  const model = matching.find(candidate => candidate.id === preferred) ?? matching[0] ?? models[0];
  return model ? [model.id] : [];
}

function initialDraft({ node, board, groups, groupId }: BatchProps, jobs: Job[]): BatchDraft {
  const hasKind = (candidate: MediaGroup) => batchModels(candidate, node.data.kind).length > 0;
  const fallbackGroup = (groups.find(candidate => candidate.id === groupId && hasKind(candidate))
    ?? groups.find(hasKind)
    ?? groups.find(candidate => candidate.id === groupId)
    ?? groups[0])?.id ?? groupId;
  const group = node.data.group ?? fallbackGroup;
  const { prompt, references } = inputs(board, node, jobs);
  return { group, prompts: [prompt], models: initialModels(groups.find(candidate => candidate.id === group), node, references.length), budget: "" };
}

export function Batch(props: BatchProps) {
  const { board, node, groups, groupId, assets, close } = props;
  const { studio } = useContext(Context);
  const { t, i18n } = useTranslation("vandCanvasBatch");
  const jobs = useStore(studio.state, state => state.lib.jobs);
  const storageError = useStore(studio.state, state => state.error);
  const origin = useRef({ studio, boardId: board.id, nodeId: node.id, kind: node.data.kind });
  const [draft, setDraft] = useState(() => initialDraft(props, jobs));
  const [review, setReview] = useState<BatchPlan>();
  const [stale, setStale] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const active = useRef<AbortController>();
  const mounted = useRef(false);
  const closing = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const scopeMatches = origin.current.studio === studio && origin.current.boardId === board.id &&
    origin.current.nodeId === node.id && origin.current.kind === node.data.kind;
  const latest = useRef({ scopeMatches, groups, groupId, assets, draft });
  const preflight = scopeMatches ? preflightBatch({ board, node, groups, groupId, assets, jobs, draft }) : undefined;
  const plan = preflight?.plan;
  const reviewedPlanChanged = !!review && (!scopeMatches || !!preflight?.issue || review.signature !== plan?.signature);
  const stage = progress ? "progress" : review ? "review" : "draft";

  useLayoutEffect(() => {
    const element = dialog.current!;
    mounted.current = true;
    element.showModal();
    return () => {
      mounted.current = false;
      active.current?.abort();
      element.close();
    };
  }, []);

  useLayoutEffect(() => {
    latest.current = { scopeMatches, groups, groupId, assets, draft };
    if (reviewedPlanChanged) {
      if (!progress && !stale) setStale(true);
      active.current?.abort("runChanged");
    }
  });

  useLayoutEffect(() => {
    dialog.current!.scrollTop = 0;
    heading.current!.focus({ preventScroll: true });
  }, [stage]);

  useLayoutEffect(() => {
    if (!review) return;
    const expected = review.signature;
    function check() {
      if (readCurrentPlan()?.signature === expected) return;
      setStale(true);
      active.current?.abort("runChanged");
    }
    const unsubscribe = studio.state.subscribe(check);
    check();
    return unsubscribe;
  }, [studio, review]);

  function readCurrentPlan(): BatchPlan | undefined {
    const current = latest.current;
    const lib = studio.lib();
    const liveBoard = lib.boards.find(candidate => candidate.id === origin.current.boardId);
    const liveNode = liveBoard?.nodes.find(candidate => candidate.id === origin.current.nodeId);
    if (!current.scopeMatches || !liveBoard || lib.current !== liveBoard.id || liveNode?.data.kind !== origin.current.kind) return;
    const result = preflightBatch({ ...current, board: liveBoard, node: liveNode, jobs: lib.jobs });
    if (result.issue || !result.plan) return;
    const liveAssets = new Map([...lib.imported, ...lib.jobs.flatMap(job => job.asset ? [job.asset] : [])].map(asset => [asset.id, asset]));
    if (result.plan.references.some(asset => {
      const live = liveAssets.get(asset.id);
      return live?.mime !== asset.mime || live?.bytes !== asset.bytes;
    })) return;
    return result.plan;
  }

  const currency = new Intl.NumberFormat(i18n.language, {
    style: "currency", currency: "CNY", currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 6,
  });
  function money(amount: number | undefined) {
    if (amount === undefined) return t("unknown");
    return amount > 0 && amount < 0.000001 ? t("below", { amount: currency.format(0.000001) }) : currency.format(amount);
  }

  function dismiss() {
    closing.current = true;
    active.current?.abort();
    close();
  }

  async function confirm() {
    if (!review || stale || reviewedPlanChanged || active.current || closing.current || studio.state.getState().error) return;
    if (readCurrentPlan()?.signature !== review.signature) {
      setStale(true);
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    const costs = review.items.map(item => `${item.amount === undefined ? t("unknown") : t("estimated", { amount: money(item.amount) })} ${t("estimateNotice")}`);
    let completed = 0;
    try {
      const approvalToken = await studio.approve(review.items.map(item => item.request), i18n.language);
      if (!approvalToken || controller.signal.aborted || !mounted.current) return;
      if (readCurrentPlan()?.signature !== review.signature) {
        setStale(true);
        return;
      }
      setProgress({ status: "running", completed: 0 });
      const result = await runBatch(studio, review, readCurrentPlan, costs, controller.signal, count => {
        completed = count;
        if (mounted.current) setProgress({ status: "running", completed });
      }, approvalToken);
      if (mounted.current) setProgress(result);
    } catch {
      if (mounted.current) setProgress({ status: "uncertain", completed });
    } finally {
      active.current = undefined;
    }
  }

  function totals(summary: BatchPlan) {
    return <div className="va-batch__totals">
      <small>{t("requests", { count: summary.items.length })}</small>
      <strong>{t("total")} · {money(summary.total)}</strong>
      <small>{t("budget")} · {summary.budget === undefined ? t("noBudget") : money(summary.budget)}</small>
    </div>;
  }

  const selectedGroup = groups.find(group => group.id === draft.group);
  const availableModels = batchModels(selectedGroup, node.data.kind);
  const unavailableModels = draft.models.filter(id => !availableModels.some(model => model.id === id));
  const total = review?.items.length ?? 0;
  const progressText = progress && t(progress.status, { number: Math.min(progress.completed + 1, total), total });
  const issue = preflight?.issue;

  return <dialog className="va-modal va-batch" ref={dialog} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); dismiss(); }}>
    <header>
      <h2 ref={heading} id={titleId} tabIndex={-1}>{t(stage === "review" ? "reviewTitle" : "title")}</h2>
      <button type="button" aria-label={t("close")} title={t("close")} onClick={dismiss}><X aria-hidden="true" /></button>
    </header>

    {progress ? <>
      <div role="status" aria-live="polite">
        <p className={progress.status === "failed" || progress.status === "uncertain" || progress.status === "storage" ? "va-error" : undefined}>{progressText}</p>
        <small>{t("finishedCount", { count: progress.completed, total })}</small>
      </div>
      <progress className="va-batch__progress" value={progress.completed} max={total} aria-label={t("finishedCount", { count: progress.completed, total })} />
      <div className="va-actions">
        {progress.status === "running" ? <button type="button" onClick={() => active.current?.abort()}>{t("stop")}</button> :
          <button className="va-primary" type="button" onClick={dismiss}>{t("close")}</button>}
      </div>
    </> : review ? <>
      <strong>{review.groupName} · #{review.items[0].request.group}</strong>
      {totals(review)}
      <div className="va-batch__references">
        <small>{review.references.length ? t("references", { count: review.references.length }) : t("noReferences")}</small>
        {review.references.map(asset => <Preview key={asset.id} asset={asset} />)}
      </div>
      <ol className="va-batch__jobs">
        {review.items.map(({ request, amount }, index) => {
          const parameters = [request.size && t("size", { value: request.size }), request.resolution && t("resolution", { value: request.resolution }),
            request.aspectRatio && t("aspect", { value: request.aspectRatio }), request.duration && t("duration", { value: request.duration })].filter(Boolean);
          return <li key={index}>
            <strong>{index + 1}. {request.model}</strong>
            {parameters.length > 0 && <small>{parameters.join(" · ")}</small>}
            <p>{request.prompt}</p>
            <p className="va-batch__estimate">{amount === undefined ? money(amount) : t("estimated", { amount: money(amount) })}</p>
          </li>;
        })}
      </ol>
      <p>{t("privacy")} {t("estimateNotice")}</p>
      {(stale || reviewedPlanChanged || storageError) && <p className="va-error" role="alert">{t(storageError ? "storage" : "reviewChanged")}</p>}
      <div className="va-actions">
        <button type="button" onClick={() => { setReview(undefined); setStale(false); }}>{t("back")}</button>
        <button type="button" className="va-primary" disabled={stale || reviewedPlanChanged || storageError}
          onClick={() => void confirm()}>{t("confirm", { count: total })}</button>
      </div>
    </> : !scopeMatches ? <p className="va-error" role="alert">{t("sourceChanged")}</p> : <>
      <p>{t("setup")}</p>
      <label>{t("group")}<select value={selectedGroup?.id ?? ""} onChange={event => {
        const group = groups.find(candidate => candidate.id === Number(event.target.value));
        const { references } = inputs(board, node, jobs);
        setDraft(previous => ({ ...previous, group: group?.id ?? 0, models: initialModels(group, node, references.length) }));
      }}>
        <option value="" disabled>{t("chooseGroup")}</option>
        {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select></label>
      <fieldset className="va-batch__models">
        <legend>{t("models")}</legend>
        <div className="va-batch__model-list">
          {availableModels.map(model => {
            const checked = draft.models.includes(model.id);
            return <label key={model.id}>
              <input type="checkbox" checked={checked} disabled={!checked && (draft.models.length + 1) * draft.prompts.length > MAX_BATCH_JOBS}
                onChange={event => {
                  const enabled = event.target.checked;
                  setDraft(previous => ({ ...previous, models: enabled ? [...previous.models, model.id] : previous.models.filter(id => id !== model.id) }));
                }} />
              <span>{model.id}</span>
            </label>;
          })}
          {unavailableModels.map(model => <label key={model}>
            <input type="checkbox" checked onChange={() => setDraft(previous => ({ ...previous, models: previous.models.filter(id => id !== model) }))} />
            <span className="va-error">{t("invalidModel", { model })}</span>
          </label>)}
        </div>
      </fieldset>
      <div className="va-batch__prompts">
        {draft.prompts.map((prompt, index) => <div className="va-batch__prompt" key={index}>
          <label>{t("prompt", { number: index + 1 })}
            <textarea rows={2} maxLength={MAX_BATCH_PROMPT_LENGTH} value={prompt}
              onChange={event => {
                const text = event.target.value;
                setDraft(previous => ({ ...previous, prompts: previous.prompts.map((value, at) => at === index ? text : value) }));
              }} />
          </label>
          {draft.prompts.length > 1 && <button type="button" aria-label={t("removePrompt", { number: index + 1 })}
            onClick={() => setDraft(previous => ({ ...previous, prompts: previous.prompts.filter((_, at) => at !== index) }))}><X aria-hidden="true" /></button>}
        </div>)}
        <button className="va-batch__add" type="button" disabled={(draft.prompts.length + 1) * Math.max(1, draft.models.length) > MAX_BATCH_JOBS}
          onClick={() => setDraft(previous => ({ ...previous, prompts: [...previous.prompts, ""] }))}><Plus aria-hidden="true" />{t("addPrompt")}</button>
      </div>
      <label>{t("budget")}<input type="text" inputMode="decimal" value={draft.budget} onChange={event => {
        const budget = event.target.value;
        setDraft(previous => ({ ...previous, budget }));
      }} /></label>
      {plan && totals(plan)}
      <p>{t("estimateNotice")} {t("tooMany", { max: MAX_BATCH_JOBS })}</p>
      {storageError ? <p className="va-error" role="status">{t("storage")}</p> :
        issue && <p className="va-error" role="status">{t(issue.key, "values" in issue ? issue.values : undefined)}</p>}
      <div className="va-actions">
        <button type="button" className="va-primary" disabled={!plan || !!issue || storageError} onClick={() => {
          if (plan && !issue && !closing.current) setReview(plan);
        }}>{t("review")}</button>
      </div>
    </>}
  </dialog>;
}

export default Batch;
