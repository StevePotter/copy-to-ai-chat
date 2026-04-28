import * as vscode from 'vscode';

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function extractHoverText(hovers: vscode.Hover[]): string | null {
    for (const hover of hovers) {
        for (const content of hover.contents) {
            let raw: string;
            if (typeof content === 'string') {
                raw = content;
            } else if (content instanceof vscode.MarkdownString) {
                raw = content.value;
            } else {
                raw = (content as { value: string }).value;
            }
            const cleaned = raw.replace(/```[\w]*\n?/g, '').replace(/\*\*/g, '').trim();
            const line = cleaned.split('\n').find(l => l.trim().length > 2);
            if (line) { return line.trim(); }
        }
    }
    return null;
}

function findScopePath(symbols: vscode.DocumentSymbol[], pos: vscode.Position): string[] {
    for (const sym of symbols) {
        if (sym.range.contains(pos)) {
            return [sym.name, ...findScopePath(sym.children, pos)];
        }
    }
    return [];
}

async function resolveSelection(editor: vscode.TextEditor): Promise<vscode.Selection | null> {
    if (!editor.selection.isEmpty) { return editor.selection; }
    const wordRange = editor.document.getWordRangeAtPosition(editor.selection.active);
    return wordRange ? new vscode.Selection(wordRange.start, wordRange.end) : null;
}

async function resolveDefinitionLocation(
    doc: vscode.TextDocument,
    pos: vscode.Position
): Promise<{ uri: vscode.Uri; startLine: number; endLine: number } | null> {
    try {
        const defs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
            'vscode.executeDefinitionProvider', doc.uri, pos
        );
        if (!defs || defs.length === 0) { return null; }
        const def = defs[0];
        if ('targetUri' in def) {
            return {
                uri: def.targetUri,
                startLine: def.targetRange.start.line + 1,
                endLine: def.targetRange.end.line + 1,
            };
        }
        return {
            uri: def.uri,
            startLine: def.range.start.line + 1,
            endLine: def.range.end.line + 1,
        };
    } catch {
        return null;
    }
}

async function doCopy(rich: boolean): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { return; }

    const doc = editor.document;
    const selection = await resolveSelection(editor);
    if (!selection) { return; }

    const trimmed = doc.getText(selection).trim();
    if (!trimmed) { return; }

    const config = vscode.workspace.getConfiguration('copyToLLM');
    const useRelativePath = config.get<boolean>('useRelativePath', true);
    const contextLines = rich ? config.get<number>('contextLines', 2) : 0;

    const isIdentifier = IDENTIFIER_RE.test(trimmed);
    const isMultiLine = selection.start.line !== selection.end.line;

    // Reference location: follow definition for identifiers if the setting is on
    let refUri = doc.uri;
    let startLine = selection.start.line + 1;
    let endLine = selection.end.line + 1;

    const followDefinition = config.get<boolean>('followDefinition', false);
    if (followDefinition && isIdentifier && !isMultiLine) {
        const def = await resolveDefinitionLocation(doc, selection.start);
        if (def) { ({ uri: refUri, startLine, endLine } = def); }
    }

    const filePath = useRelativePath
        ? vscode.workspace.asRelativePath(refUri, false)
        : refUri.fsPath;

    // Rich-only: hover text + enclosing scope
    let hoverText: string | null = null;
    let scopeLabel: string | null = null;

    if (rich) {
        const [hovers, docSymbols] = await Promise.all([
            (isIdentifier && !isMultiLine)
                ? Promise.resolve(vscode.commands.executeCommand<vscode.Hover[]>(
                    'vscode.executeHoverProvider', doc.uri, selection.start
                  )).catch(() => null)
                : Promise.resolve(null),
            Promise.resolve(vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
                'vscode.executeDocumentSymbolProvider', doc.uri
            )).catch(() => null),
        ]);

        hoverText = hovers ? extractHoverText(hovers) : null;

        if (docSymbols) {
            const path = findScopePath(docSymbols, selection.start);
            const filtered = (isIdentifier && path[path.length - 1] === trimmed)
                ? path.slice(0, -1)
                : path;
            if (filtered.length > 0) { scopeLabel = filtered.join(' > '); }
        }
    }

    // Context block (rich only, when contextLines > 0)
    let contextBlock: string | null = null;
    if (contextLines > 0) {
        try {
            const targetDoc = refUri.toString() === doc.uri.toString()
                ? doc
                : await vscode.workspace.openTextDocument(refUri);
            const total = targetDoc.lineCount;
            const ctxStart = Math.max(0, startLine - 1 - contextLines);
            const ctxEnd = Math.min(total - 1, endLine - 1 + contextLines);
            const lines: string[] = [];
            for (let i = ctxStart; i <= ctxEnd; i++) { lines.push(targetDoc.lineAt(i).text); }
            const focusNote = startLine === endLine
                ? `focus: line ${startLine}`
                : `selection: lines ${startLine}-${endLine}`;
            const scopeNote = scopeLabel ? `  [${scopeLabel}]` : '';
            const header = `# ${filePath}:${ctxStart + 1}-${ctxEnd + 1}  (${focusNote})${scopeNote}`;
            contextBlock = `\`\`\`${doc.languageId}\n${header}\n${lines.join('\n')}\n\`\`\``;
        } catch { /* unreadable */ }
    }

    // Assemble output
    const lineRef = startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`;
    const scopePart = scopeLabel ? `  [${scopeLabel}]` : '';

    let output: string;
    if (isMultiLine) {
        output = contextBlock
            ?? `\`\`\`${doc.languageId}\n# ${filePath}:${lineRef}${scopePart}\n${trimmed}\n\`\`\``;
    } else if (isIdentifier) {
        const parts = [`\`${trimmed}\` (${filePath}:${lineRef}${scopePart})`];
        if (hoverText) { parts.push(hoverText); }
        if (contextBlock) { parts.push(contextBlock); }
        output = parts.join('\n');
    } else {
        const ref = `\`${trimmed}\` (${filePath}:${lineRef}${scopePart})`;
        output = contextBlock ? `${ref}\n${contextBlock}` : ref;
    }

    await vscode.env.clipboard.writeText(output);
    vscode.window.setStatusBarMessage(`$(clippy) Copied with reference — ${filePath}:${lineRef}`, 3000);
}

export function activate(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.commands.registerCommand('copy-to-llm.copyWithReference', () => doCopy(false)),
        vscode.commands.registerCommand('copy-to-llm.richCopyWithReference', () => doCopy(true)),
    );
}

export function deactivate() {}
