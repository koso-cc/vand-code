import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/base/buttons/button";
import ChevronLeft from "lucide-react/dist/esm/icons/chevron-left";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right";

const PAGE_SIZE = 500;

export function ReviewDiff({ patch }: { patch: string }) {
  const { t } = useTranslation("vandReview");
  const [page, setPage] = useState(0);
  const scroll = useRef<HTMLPreElement>(null);
  const lines = useMemo(() => {
    const rows = patch.split(/\r?\n/);
    if (rows.at(-1) === "") rows.pop();
    // Targets are already identified by the relative path above the preview.
    // Strip transport headers to avoid displaying host paths from a patch.
    const start = rows.findIndex((row) => row.startsWith("@@ "));
    return start === -1 ? [] : rows.slice(start);
  }, [patch]);
  const pages = Math.ceil(lines.length / PAGE_SIZE);
  const currentPage = Math.min(page, pages - 1);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [currentPage]);

  if (pages === 0) return <p className="vr-diff-message text-text-secondary">{t("noDiff")}</p>;

  return (
    <>
      <pre ref={scroll} className="vr-patch code-typography" aria-label={t("diff")} tabIndex={0}>
        <code>{lines.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map((line, index) => (
          <span
            key={index}
            className={line.startsWith("+") ? "vr-line-add" : line.startsWith("-") ? "vr-line-remove" : line.startsWith("@@ ") ? "vr-line-hunk" : undefined}
          >{line}{"\n"}</span>
        ))}</code>
      </pre>
      {pages > 1 && (
        <div className="vr-pagination">
          <Button size="xs" variant="ghost" iconOnly leadingIcon={ChevronLeft} aria-label={t("previous")}
            disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} />
          <span role="status">{t("page", { page: currentPage + 1, total: pages })}</span>
          <Button size="xs" variant="ghost" iconOnly leadingIcon={ChevronRight} aria-label={t("next")}
            disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)} />
        </div>
      )}
    </>
  );
}
