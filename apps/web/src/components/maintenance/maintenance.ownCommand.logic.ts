import type { MaintenanceInput, MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";

export interface OwnCommandForm {
  name: string;
  command: string;
  program: string;
  website: string;
  automatic: boolean;
}

/** A tool being added starts empty; a listed one starts with what is saved for it. */
export function ownCommandForm(program: MaintenanceProgram | null): OwnCommandForm {
  const saved = program?.ownCommand;
  return {
    name: program?.name ?? "",
    command: saved?.command ?? "",
    program: saved?.program ?? "",
    website: saved?.website ?? "",
    automatic: saved?.automatic ?? program?.enabled ?? true,
  };
}

/** The https address of a site, also when typed without `https://`. Null when it is not one. */
export function websiteAddress(value: string): string | null {
  const text = value.trim();
  const address = /^[a-z][a-z\d+.-]*:\/\//iu.test(text) ? text : `https://${text}`;
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  return url.protocol === "https:" && !url.username && !url.password && url.hostname.includes(".")
    ? url.origin
    : null;
}

/** What is still wrong with the form, in words shown beside the field. */
export function ownCommandProblems(form: OwnCommandForm) {
  return {
    name: form.name.trim() ? null : "Enter a name.",
    command: form.command.trim() ? null : "Enter the update command.",
    website:
      !form.website.trim() || websiteAddress(form.website)
        ? null
        : "Enter an https address, for example example.com.",
  };
}

export function saveCommandInput(
  form: OwnCommandForm,
  program: MaintenanceProgram | null,
  revision: number,
): MaintenanceInput {
  return {
    action: "saveCommand",
    revision,
    installationId: program?.id ?? null,
    name: form.name.trim(),
    command: form.command.trim(),
    program: form.program.trim() || null,
    website: form.website.trim() ? websiteAddress(form.website) : null,
    automatic: form.automatic,
  };
}

/** Straight from the site the user named, so no other service learns which tools they use. */
export const toolLogoUrl = (website: string | null | undefined) =>
  website ? `${website}/favicon.ico` : null;
