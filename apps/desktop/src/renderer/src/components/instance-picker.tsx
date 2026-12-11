"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@multica/views/i18n";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Check, ChevronDown, Loader2, Plus, Trash2, X } from "@multica/ui/icons";
import type { InstanceView } from "../../../shared/instance-api";

/**
 * Server selector shown above the sign-in form.
 *
 * Why it lives on the login page rather than in Settings: the API base URL is
 * fixed when the process starts, so switching servers means restarting into a
 * different instance. The login page is the only moment where that is true
 * without interrupting a session — and it is exactly where the user is about
 * to state which server they want to sign in to.
 *
 * Switching instances relaunches the app. `use()` returning
 * `{ relaunch: true }` means this renderer is about to be replaced, so nothing
 * after that call needs to update UI state.
 */
export function InstancePicker() {
  const { t } = useT("auth");
  const [items, setItems] = useState<InstanceView[]>([]);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [apiUrl, setApiUrl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    const api = window.desktopAPI.instances;
    // Older preload bundles (and most unit-test mocks) have no instance API;
    // the picker is an enhancement, never a requirement for signing in.
    if (!api) return;
    try {
      setItems(await api.list());
    } catch {
      // Keep whatever list we already have rather than blanking the control.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Click outside closes the dropdown. Pointerdown rather than click so the
  // menu closes before a button underneath receives the event.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const current = items.find((item) => item.current) ?? null;
  const currentLabel =
    current?.label ??
    window.desktopAPI.instances?.current()?.name ??
    t(($) => $.instancePicker.label);

  const select = async (instance: string) => {
    const api = window.desktopAPI.instances;
    if (!api) return;
    setError(null);
    setBusy(true);
    try {
      const result = await api.use({ instance });
      if (!result.ok) {
        setError(
          result.error === "already-running"
            ? t(($) => $.instancePicker.alreadyRunning)
            : result.error,
        );
        return;
      }
      // A relaunch replaces this process; only a no-op switch returns here.
      setOpen(false);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const submitAdd = async () => {
    const api = window.desktopAPI.instances;
    if (!api) return;
    setError(null);
    setBusy(true);
    try {
      const added = await api.add({
        apiUrl: apiUrl.trim(),
        instance: name.trim() || null,
        // The probe is advisory: a self-hosted server with a self-signed
        // certificate fails it while working perfectly.
        skipProbe: true,
      });
      if (!added.ok) {
        setError(added.error);
        return;
      }
      setAdding(false);
      setApiUrl("");
      setName("");
      await refresh();
      await select(added.instance);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: InstanceView) => {
    const api = window.desktopAPI.instances;
    if (!api) return;
    setBusy(true);
    try {
      const result = await api.remove({ instance: item.instance });
      if (!result.ok) {
        setError(
          result.error === "already-running"
            ? t(($) => $.instancePicker.alreadyRunning)
            : result.error === "current-instance"
              ? t(($) => $.instancePicker.switchHint)
              : result.error,
        );
        return;
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={t(($) => $.instancePicker.label)}
        className="flex w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-left text-body transition-colors hover:bg-accent"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-muted-foreground">
            {t(($) => $.instancePicker.label)}
          </span>
          <span className="truncate">{currentLabel}</span>
        </span>
        <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
      </button>

      {open && (
        <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-md border bg-popover shadow-surface">
          <ul className="max-h-64 overflow-y-auto py-1">
            {items.map((item) => (
              <li key={item.instance}>
                <div className="flex items-center gap-2 px-2 py-1.5 hover:bg-accent">
                  <button
                    type="button"
                    disabled={busy || (item.running && !item.current)}
                    onClick={() => void select(item.instance)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:opacity-50"
                  >
                    <span className="w-4 shrink-0">
                      {item.current && (
                        <Check className="size-3.5" aria-hidden="true" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{item.label}</span>
                      <span className="flex items-center gap-1.5 text-caption text-muted-foreground">
                        <span className="truncate">{item.apiUrl}</span>
                        {item.running && (
                          <span className="shrink-0 rounded bg-muted px-1">
                            {t(($) => $.instancePicker.running)}
                          </span>
                        )}
                        {item.pending && (
                          <span className="shrink-0 rounded bg-muted px-1">
                            {t(($) => $.instancePicker.notSignedIn)}
                          </span>
                        )}
                        {item.unreachable && (
                          <span className="shrink-0 rounded bg-muted px-1">
                            {t(($) => $.instancePicker.unreachable)}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                  {!item.current && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void remove(item)}
                      aria-label={t(($) => $.instancePicker.remove)}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-background disabled:opacity-50"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          <div className="border-t p-1">
            {adding ? (
              <div className="space-y-2 p-2">
                <label className="block text-caption text-muted-foreground">
                  {t(($) => $.instancePicker.address)}
                  <Input
                    autoFocus
                    value={apiUrl}
                    onChange={(event) => setApiUrl(event.target.value)}
                    placeholder={t(($) => $.instancePicker.addressPlaceholder)}
                    className="mt-1"
                  />
                </label>
                <label className="block text-caption text-muted-foreground">
                  {t(($) => $.instancePicker.name)}
                  <Input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={t(($) => $.instancePicker.nameHint)}
                    className="mt-1"
                  />
                </label>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setAdding(false);
                      setError(null);
                    }}
                  >
                    {t(($) => $.instancePicker.cancel)}
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy || apiUrl.trim().length === 0}
                    onClick={() => void submitAdd()}
                  >
                    {busy ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      t(($) => $.instancePicker.submit)
                    )}
                  </Button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAdding(true);
                  setError(null);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-body hover:bg-accent"
              >
                <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                {t(($) => $.instancePicker.add)}
              </button>
            )}
          </div>

          {error && (
            <div className="flex items-start gap-2 border-t px-2 py-1.5 text-caption text-destructive">
              <X className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
