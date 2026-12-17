import { useState, type FormEvent } from "react";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ErrorBox, touchInput } from "@/components/FormField";
import { useCategories, useDeleteCategory, useSaveCategory } from "@/hooks/useCatalog";
import type { Category } from "@/lib/catalog";
import { friendlyDbError } from "@/lib/productForm";

export function CategoriesPanel() {
  const { data: categories = [], isLoading, error: loadError } = useCategories();
  const save = useSaveCategory();
  const remove = useDeleteCategory();

  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const [toDelete, setToDelete] = useState<Category | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(friendlyDbError(err));
      return false;
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    if (await run(() => save.mutateAsync({ name }))) setNewName("");
  }

  async function rename(e: FormEvent) {
    e.preventDefault();
    if (!editing || !editing.name.trim()) return;
    if (await run(() => save.mutateAsync(editing))) setEditing(null);
  }

  async function confirmDelete() {
    if (!toDelete) return;
    const id = toDelete.id;
    setToDelete(null);
    await run(() => remove.mutateAsync(id));
  }

  return (
    <div className="max-w-xl space-y-4">
      <form onSubmit={add} className="flex gap-2">
        <Input
          aria-label="New category name"
          placeholder="New category name"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          className={touchInput}
        />
        <Button type="submit" className="h-11 px-4 text-base" disabled={!newName.trim() || save.isPending}>
          <Plus /> Add
        </Button>
      </form>

      {error && <ErrorBox>{error}</ErrorBox>}
      {loadError && <ErrorBox>Could not load categories: {String(loadError)}</ErrorBox>}

      {isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : categories.length === 0 ? (
        <p className="text-muted-foreground">No categories yet. Add one above.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {categories.map((c) =>
            editing?.id === c.id ? (
              <li key={c.id} className="p-2">
                <form onSubmit={rename} className="flex gap-2">
                  <Input
                    aria-label="Category name"
                    autoFocus
                    value={editing.name}
                    onChange={(e) => setEditing({ id: c.id, name: e.target.value })}
                    className={touchInput}
                  />
                  <Button type="submit" size="icon-lg" className="size-11" aria-label="Save name" disabled={!editing.name.trim()}>
                    <Check />
                  </Button>
                  <Button type="button" variant="outline" size="icon-lg" className="size-11" aria-label="Cancel" onClick={() => setEditing(null)}>
                    <X />
                  </Button>
                </form>
              </li>
            ) : (
              <li key={c.id} className="flex items-center gap-2 p-2 pl-4">
                <span className="flex-1 text-base">{c.name}</span>
                <span className="text-sm text-muted-foreground">
                  {c.product_count} {c.product_count === 1 ? "product" : "products"}
                </span>
                <Button variant="outline" size="icon-lg" className="size-11" aria-label={`Rename ${c.name}`} onClick={() => setEditing({ id: c.id, name: c.name })}>
                  <Pencil />
                </Button>
                <Button variant="destructive" size="icon-lg" className="size-11" aria-label={`Delete ${c.name}`} onClick={() => setToDelete(c)}>
                  <Trash2 />
                </Button>
              </li>
            ),
          )}
        </ul>
      )}

      <AlertDialog open={toDelete !== null} onOpenChange={(open) => !open && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{toDelete?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {toDelete && toDelete.product_count > 0
                ? `Its ${toDelete.product_count} ${toDelete.product_count === 1 ? "product stays" : "products stay"} in the shop with no category.`
                : "No products use this category."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11 px-4 text-base">Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" className="h-11 px-4 text-base" onClick={confirmDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
