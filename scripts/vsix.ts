/**
 * The VS Code extension (editors/vscode) as a .vsix, made by hand: a zip with the extension's files and the two
 * manifests VS Code reads, so no packaging tool comes in. The extension's code goes in one file, with
 * vscode-languageclient inside it; `vscode` is VS Code's own. `bun run vsix` writes dist/release/kli-runbook-<v>.vsix;
 * the release builds it with the binaries.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const ext = join(root, "editors", "vscode");

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Builds the .vsix in `out` and gives its file name. The extension's version is Kli's: they go up together. */
export async function vsix(out: string): Promise<string> {
  const kli = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(ext, "package.json"), "utf8"));
  if (manifest.version !== kli.version) throw new Error(`editors/vscode/package.json is at ${manifest.version} and Kli at ${kli.version}: they go up together`);
  const types = Bun.spawnSync([join(root, "node_modules", ".bin", "tsc"), "--noEmit", "-p", ext], { cwd: root, stdout: "inherit", stderr: "inherit" });
  if (types.exitCode !== 0) throw new Error("the extension's types do not check (tsc -p editors/vscode)");

  const stage = join(root, "dist", "vsix");
  rmSync(stage, { recursive: true, force: true });
  const files = join(stage, "extension");
  mkdirSync(join(files, "dist"), { recursive: true });
  const built = await Bun.build({ entrypoints: [join(ext, "src", "extension.ts")], target: "node", format: "cjs", minify: true, external: ["vscode"], outdir: join(files, "dist") });
  if (!built.success) throw new Error(built.logs.map(String).join("\n"));
  const { devDependencies: _dev, ...shipped } = manifest;
  writeFileSync(join(files, "package.json"), JSON.stringify(shipped, null, 2) + "\n");
  for (const f of ["README.md", "language-configuration.json", "syntaxes"]) cpSync(join(ext, f), join(files, f), { recursive: true });
  cpSync(join(root, "LICENSE.md"), join(files, "LICENSE.md"));

  writeFileSync(
    join(stage, "[Content_Types].xml"),
    `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".md" ContentType="text/markdown"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>
`,
  );
  writeFileSync(
    join(stage, "extension.vsixmanifest"),
    `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(manifest.name)}" Version="${xml(manifest.version)}" Publisher="${xml(manifest.publisher)}" />
    <DisplayName>${xml(manifest.displayName)}</DisplayName>
    <Description xml:space="preserve">${xml(manifest.description)}</Description>
    <Tags>${xml(manifest.keywords.join(","))}</Tags>
    <Categories>${xml(manifest.categories.join(","))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(manifest.engines.vscode)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="${xml(manifest.repository.url)}" />
    </Properties>
    <License>extension/LICENSE.md</License>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.md" Addressable="true" />
  </Assets>
</PackageManifest>
`,
  );

  mkdirSync(out, { recursive: true });
  const name = `${manifest.name}-${manifest.version}.vsix`;
  rmSync(join(out, name), { force: true });
  const zip = Bun.spawnSync(["zip", "-q", "-X", "-r", join(out, name), "[Content_Types].xml", "extension.vsixmanifest", "extension"], { cwd: stage, stdout: "inherit", stderr: "inherit" });
  if (zip.exitCode !== 0) throw new Error("zip did not make the .vsix");
  rmSync(stage, { recursive: true, force: true });
  return name;
}

if (import.meta.main) console.log(await vsix(join(root, "dist", "release")));
