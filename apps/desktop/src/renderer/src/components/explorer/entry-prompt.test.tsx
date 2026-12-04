import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EntryPrompt, type PromptRequest } from "./entry-prompt";

/**
 * The dialog every write command that needs a name goes through.
 *
 * What matters here is the keyboard contract (`Enter` accepts, `Esc` abandons)
 * and that a failed attempt is *visible*: the caller keeps the dialog open and
 * passes the reason back, so the reader can correct one character instead of
 * starting over.
 */

const request: PromptRequest = {
  title: "Rename",
  label: "Name",
  initialValue: "app.ts",
  confirm: "OK",
  cancel: "Cancel",
};

function setup(overrides: Partial<PromptRequest> = {}, error?: string) {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  render(
    <EntryPrompt
      request={{ ...request, ...overrides }}
      error={error}
      onSubmit={onSubmit}
      onCancel={onCancel}
    />,
  );
  return { onSubmit, onCancel };
}

describe("EntryPrompt", () => {
  it("pre-fills the current name and focuses the input", () => {
    setup();
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    expect(input.value).toBe("app.ts");
    expect(document.activeElement).toBe(input);
  });

  it("selects the stem, not the extension, so renaming keeps the suffix", () => {
    setup();
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    // 0..3 is "app" in "app.ts"; typing replaces it and leaves ".ts".
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(3);
  });

  it("submits the typed name on Enter", () => {
    const { onSubmit } = setup();
    const input = screen.getByLabelText("Name");
    fireEvent.change(input, { target: { value: "main.ts" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("main.ts");
  });

  it("trims the value before submitting", () => {
    const { onSubmit } = setup();
    const input = screen.getByLabelText("Name");
    fireEvent.change(input, { target: { value: "  spaced.ts  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("spaced.ts");
  });

  it("abandons on Escape", () => {
    const { onCancel, onSubmit } = setup();
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("refuses to submit an empty name", () => {
    const { onSubmit } = setup();
    const input = screen.getByLabelText("Name");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "OK" })).toBeDisabled();
  });

  it("shows the reason from the last attempt and keeps the typed name", () => {
    setup({ initialValue: "" }, "A file or folder with that name already exists");
    expect(
      screen.getByRole("alert").textContent,
    ).toContain("already exists");
    // Still editable: the reader is one character away from a valid name.
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "taken.md" } });
    expect(input.value).toBe("taken.md");
  });

  it("names the destination directory in the hint", () => {
    setup({ title: "New File", hint: "src/deep" });
    expect(screen.getByText("src/deep")).toBeInTheDocument();
  });

  it("cancels on a click outside the panel but not inside it", () => {
    const { onCancel } = setup();
    const backdrop = document.querySelector("[data-entry-prompt]") as HTMLElement;
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.mouseDown(backdrop);
    expect(onCancel).toHaveBeenCalled();
  });
});
