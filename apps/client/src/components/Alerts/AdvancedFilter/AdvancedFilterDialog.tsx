import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { alertExpressionTransportProblem, parseAlertExpression, printAlertExpression } from '@OpsiMate/shared';
import { ListFilter, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
	BuilderGroup,
	BuilderNode,
	BuilderRule,
	OPERATOR_OPTIONS,
	appendToGroup,
	builderToText,
	fieldOptions,
	incompleteRuleCount,
	newGroup,
	newRule,
	operatorTakesValue,
	removeNode,
	textToBuilder,
	updateNode,
} from './AdvancedFilter.utils';

export interface AdvancedFilterDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	// The expression in force ('' for none); Apply hands back the new text, '' to clear.
	expression: string;
	onApply: (expression: string) => void;
	// Tag keys the current alerts carry, for the field pickers.
	tagKeys: string[];
}

type Mode = 'builder' | 'text';

// Where an advanced filter is written. Two views of one expression: a rule builder
// (groups that match ALL or ANY of their rules, each rule or group negatable) for most
// people, and the text itself for those who type — switching tabs converts, and a text
// that does not parse keeps the text tab open and says where it broke. Lives in a
// dialog: the filter sidebar is 192px wide, no place for a builder.
export const AdvancedFilterDialog = ({
	open,
	onOpenChange,
	expression,
	onApply,
	tagKeys,
}: AdvancedFilterDialogProps) => (
	<Dialog open={open} onOpenChange={onOpenChange}>
		<DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
			{/* The content unmounts with the dialog, so each opening starts a fresh editor from
			    the expression in force. */}
			<AdvancedFilterEditor
				expression={expression}
				tagKeys={tagKeys}
				onApply={onApply}
				onClose={() => onOpenChange(false)}
			/>
		</DialogContent>
	</Dialog>
);

interface AdvancedFilterEditorProps {
	expression: string;
	tagKeys: string[];
	onApply: (expression: string) => void;
	onClose: () => void;
}

const AdvancedFilterEditor = ({ expression, tagKeys, onApply, onClose }: AdvancedFilterEditorProps) => {
	const [mode, setMode] = useState<Mode>('builder');
	const [root, setRoot] = useState<BuilderGroup>(() => (expression ? textToBuilder(expression) : newGroup()));
	const [text, setText] = useState(expression);

	const parsedText = useMemo(() => (text.trim() === '' ? null : parseAlertExpression(text)), [text]);
	// A syntax error, or — for text that parses — the transport cap (bytes once URL-encoded).
	const textError = useMemo(() => {
		if (!parsedText) return null;
		if (parsedText.ok === false) return parsedText;
		const problem = alertExpressionTransportProblem(text);
		return problem ? { message: problem, position: text.length } : null;
	}, [parsedText, text]);
	// Format offers the canonical text only when that text is itself accepted: quotes
	// and spelled-out ANDs make it longer than what was typed, and a text right under
	// the length cap could otherwise be replaced by one over it.
	const formatted = useMemo(() => {
		if (!parsedText?.ok) return null;
		const canonical = printAlertExpression(parsedText.expression);
		return parseAlertExpression(canonical).ok && alertExpressionTransportProblem(canonical) === null
			? canonical
			: null;
	}, [parsedText]);
	const builderText = useMemo(() => builderToText(root), [root]);
	const incomplete = useMemo(() => incompleteRuleCount(root), [root]);

	const switchMode = (next: string) => {
		if (next === mode) return;
		if (next === 'text') {
			// The text tab shows what the builder produces, which leaves incomplete rules
			// out. A rule that would be dropped from a non-empty result blocks the switch,
			// like Apply. When only incomplete rules are left, the text shown is the
			// expression in force (a reopened `summary = ""` must not vanish on the way to
			// the text). No rules at all means the person cleared them: the text is empty.
			if (incomplete > 0 && builderText !== '') return;
			setText(builderText === '' && incomplete > 0 ? expression : builderText);
			setMode('text');
			return;
		}
		// Back to the builder only with a text the builder can show.
		if (textError) return;
		setRoot(text.trim() === '' ? newGroup() : textToBuilder(text));
		setMode('builder');
	};

	// What the builder produces is checked like typed text: a value long enough to
	// push the expression past the parser's caps must be caught here, not by a 400 on
	// the next request. Incomplete rules block Apply too — a rule the person wrote and
	// then silently dropped would change the filter behind their back.
	const builderParsed = useMemo(() => (builderText === '' ? null : parseAlertExpression(builderText)), [builderText]);
	const builderError = useMemo(() => {
		if (!builderParsed) return null;
		if (builderParsed.ok === false) return builderParsed;
		const problem = alertExpressionTransportProblem(builderText);
		return problem ? { message: problem, position: builderText.length } : null;
	}, [builderParsed, builderText]);

	const result = mode === 'builder' ? builderText : text.trim();
	const canApply = mode === 'builder' ? incomplete === 0 && !builderError : !textError;

	const apply = () => {
		if (!canApply) return;
		onApply(result);
		onClose();
	};

	const usedFields = useMemo(() => {
		const out: string[] = [];
		const walk = (node: BuilderNode): void => {
			if (node.kind === 'rule') out.push(node.field);
			else node.items.forEach(walk);
		};
		walk(root);
		return out;
	}, [root]);
	const options = useMemo(() => fieldOptions(tagKeys, usedFields), [tagKeys, usedFields]);

	return (
		<>
			<DialogHeader>
				<DialogTitle>Advanced filter</DialogTitle>
				<DialogDescription>
					Combine conditions with AND, OR and NOT. The filter applies on top of the sidebar filters and the
					search, and saves with the dashboard.
				</DialogDescription>
			</DialogHeader>

			<Tabs value={mode} onValueChange={switchMode} className="min-h-0 flex-1 overflow-y-auto pr-1">
				<TabsList>
					<TabsTrigger value="builder">Builder</TabsTrigger>
					<TabsTrigger
						value="text"
						disabled={mode === 'builder' && incomplete > 0 && builderText !== ''}
						title={
							mode === 'builder' && incomplete > 0 && builderText !== ''
								? 'Complete or remove the incomplete rules first'
								: undefined
						}
					>
						Text
					</TabsTrigger>
				</TabsList>

				<TabsContent value="builder" className="space-y-3">
					<GroupEditor group={root} isRoot options={options} onChange={setRoot} onRemove={() => undefined} />
					<div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
						<span className="text-muted-foreground">Reads as: </span>
						{builderText ? (
							<code className="break-words text-foreground">{builderText}</code>
						) : (
							<span className="text-muted-foreground">nothing yet — add a condition</span>
						)}
						{incomplete > 0 && (
							<span role="alert" className="ml-2 text-muted-foreground">
								Complete or remove {incomplete} incomplete {incomplete === 1 ? 'rule' : 'rules'} to
								apply.
							</span>
						)}
						{builderError && (
							<p role="alert" className="mt-1 text-destructive">
								{builderError.message} (at character {builderError.position + 1})
							</p>
						)}
					</div>
				</TabsContent>

				<TabsContent value="text" className="space-y-2">
					<Textarea
						value={text}
						onChange={(event) => setText(event.target.value)}
						aria-label="Advanced filter text"
						aria-invalid={textError ? true : undefined}
						placeholder='(application = "shark" AND site = "japan" AND NOT site = "israel") AND (alertName contains "1234" OR alertName contains "213")'
						className="min-h-28 font-mono text-xs"
						spellCheck={false}
					/>
					<div className="flex items-start justify-between gap-3 text-xs">
						{textError ? (
							<p role="alert" className="text-destructive">
								{textError.message} (at character {textError.position + 1})
							</p>
						) : (
							<p className="text-muted-foreground">
								Fields: alertName, summary, status, severity, type, owner, lastComment, or a tag key.
								Operators: =, !=, contains, not contains, starts with, exists, not exists. AND / OR /
								NOT, parentheses.
							</p>
						)}
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="shrink-0"
							disabled={formatted === null}
							title={
								parsedText?.ok && formatted === null
									? 'The canonical form would be longer than the expression allows'
									: undefined
							}
							onClick={() => {
								if (formatted !== null) setText(formatted);
							}}
						>
							Format
						</Button>
					</div>
				</TabsContent>
			</Tabs>

			<DialogFooter className="gap-2 sm:justify-between">
				<Button
					type="button"
					variant="ghost"
					onClick={() => {
						onApply('');
						onClose();
					}}
					disabled={!expression}
				>
					Clear filter
				</Button>
				<div className="flex gap-2">
					<Button type="button" variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button type="button" onClick={apply} disabled={!canApply}>
						Apply
					</Button>
				</div>
			</DialogFooter>
		</>
	);
};

interface GroupEditorProps {
	group: BuilderGroup;
	isRoot?: boolean;
	options: ReturnType<typeof fieldOptions>;
	onChange: (root: BuilderGroup) => void;
	onRemove: () => void;
	// The root group edits itself; a nested group edits through the root.
	root?: BuilderGroup;
}

// One group: how its items combine, its items (rules and nested groups), and the ways
// to add to it. Edits are applied to the ROOT by id, so a nested editor only needs the
// root setter.
const GroupEditor = ({ group, isRoot = false, options, onChange, onRemove, root }: GroupEditorProps) => {
	const theRoot = root ?? group;
	const setJoin = (join: 'and' | 'or') =>
		onChange(updateNode(theRoot, group.id, (node) => (node.kind === 'group' ? { ...node, join } : node)));
	const toggleNot = () =>
		onChange(updateNode(theRoot, group.id, (node) => (node.kind === 'group' ? { ...node, not: !node.not } : node)));

	return (
		<div
			className={cn(
				'space-y-2 rounded-md border border-border p-3',
				!isRoot && 'bg-muted/20',
				group.not && 'border-destructive/40'
			)}
			data-testid={isRoot ? 'advanced-root-group' : 'advanced-group'}
		>
			<div className="flex flex-wrap items-center gap-2 text-xs">
				{!isRoot && (
					<Button
						type="button"
						variant={group.not ? 'destructive' : 'outline'}
						size="sm"
						className="h-7 px-2"
						onClick={toggleNot}
						aria-pressed={group.not}
						aria-label="Negate this group"
					>
						NOT
					</Button>
				)}
				<span className="text-muted-foreground">Match</span>
				<Select value={group.join} onValueChange={(value) => setJoin(value as 'and' | 'or')}>
					<SelectTrigger className="h-7 w-28 text-xs" aria-label="How the conditions combine">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="and">all (AND)</SelectItem>
						<SelectItem value="or">any (OR)</SelectItem>
					</SelectContent>
				</Select>
				<span className="text-muted-foreground">of the following</span>
				<div className="ml-auto flex items-center gap-1">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="h-7 gap-1 px-2"
						onClick={() => onChange(appendToGroup(theRoot, group.id, newRule()))}
					>
						<Plus className="h-3.5 w-3.5" /> Condition
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="h-7 gap-1 px-2"
						onClick={() => onChange(appendToGroup(theRoot, group.id, newGroup('or')))}
					>
						<Plus className="h-3.5 w-3.5" /> Group
					</Button>
					{!isRoot && (
						<Button
							type="button"
							variant="ghost"
							size="icon"
							className="h-7 w-7 text-muted-foreground hover:text-destructive"
							onClick={onRemove}
							aria-label="Remove this group"
						>
							<Trash2 className="h-3.5 w-3.5" />
						</Button>
					)}
				</div>
			</div>

			<div className="space-y-2">
				{group.items.map((item) =>
					item.kind === 'rule' ? (
						<RuleEditor
							key={item.id}
							rule={item}
							options={options}
							onChange={(update) =>
								onChange(
									updateNode(theRoot, item.id, (node) => (node.kind === 'rule' ? update(node) : node))
								)
							}
							onRemove={() => onChange(removeNode(theRoot, item.id))}
						/>
					) : (
						<GroupEditor
							key={item.id}
							group={item}
							options={options}
							root={theRoot}
							onChange={onChange}
							onRemove={() => onChange(removeNode(theRoot, item.id))}
						/>
					)
				)}
				{group.items.length === 0 && (
					<p className="text-xs text-muted-foreground">Empty group — add a condition, or remove it.</p>
				)}
			</div>
		</div>
	);
};

interface RuleEditorProps {
	rule: BuilderRule;
	options: ReturnType<typeof fieldOptions>;
	onChange: (update: (rule: BuilderRule) => BuilderRule) => void;
	onRemove: () => void;
}

const CUSTOM_TAG = '__custom_tag__';

const RuleEditor = ({ rule, options, onChange, onRemove }: RuleEditorProps) => {
	const known = options.some((option) => option.value === rule.field);
	const [customTag, setCustomTag] = useState(!known && rule.field !== '');
	const takesValue = operatorTakesValue(rule.op);
	const fields = options.filter((o) => o.group === 'Fields');
	const tags = options.filter((o) => o.group === 'Tags');

	return (
		<div className="flex flex-wrap items-center gap-2" data-testid="advanced-rule">
			<Button
				type="button"
				variant={rule.not ? 'destructive' : 'outline'}
				size="sm"
				className="h-8 px-2 text-xs"
				onClick={() => onChange((r) => ({ ...r, not: !r.not }))}
				aria-pressed={rule.not}
				aria-label="Negate this condition"
			>
				NOT
			</Button>
			{customTag ? (
				<div className="flex items-center gap-1">
					<Input
						value={rule.field.startsWith('tagKey:') ? rule.field.slice('tagKey:'.length) : rule.field}
						onChange={(event) => onChange((r) => ({ ...r, field: `tagKey:${event.target.value}` }))}
						placeholder="tag key"
						aria-label="Tag key"
						className="h-8 w-40 text-xs"
					/>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						className="h-8 w-8 text-muted-foreground"
						onClick={() => {
							setCustomTag(false);
							onChange((r) => ({ ...r, field: 'alertName' }));
						}}
						aria-label="Choose from the field list instead"
						title="Choose from the field list instead"
					>
						<ListFilter className="h-3.5 w-3.5" />
					</Button>
				</div>
			) : (
				<Select
					value={rule.field}
					onValueChange={(value) => {
						if (value === CUSTOM_TAG) {
							setCustomTag(true);
							onChange((r) => ({ ...r, field: 'tagKey:' }));
							return;
						}
						onChange((r) => ({ ...r, field: value }));
					}}
				>
					<SelectTrigger className="h-8 w-44 text-xs" aria-label="Field">
						<SelectValue placeholder="Field" />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							<SelectLabel>Fields</SelectLabel>
							{fields.map((option) => (
								<SelectItem key={option.value} value={option.value}>
									{option.label}
								</SelectItem>
							))}
						</SelectGroup>
						<SelectGroup>
							<SelectLabel>Tags</SelectLabel>
							{tags.map((option) => (
								<SelectItem key={option.value} value={option.value}>
									{option.label}
								</SelectItem>
							))}
							<SelectItem value={CUSTOM_TAG}>Other tag…</SelectItem>
						</SelectGroup>
					</SelectContent>
				</Select>
			)}
			<Select
				value={rule.op}
				onValueChange={(value) => onChange((r) => ({ ...r, op: value as BuilderRule['op'] }))}
			>
				<SelectTrigger className="h-8 w-40 text-xs" aria-label="Operator">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{OPERATOR_OPTIONS.map((option) => (
						<SelectItem key={option.op} value={option.op}>
							{option.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{takesValue && (
				<Input
					value={rule.value}
					onChange={(event) => onChange((r) => ({ ...r, value: event.target.value }))}
					placeholder="value"
					aria-label="Value"
					className="h-8 min-w-[10rem] flex-1 text-xs"
				/>
			)}
			<Button
				type="button"
				variant="ghost"
				size="icon"
				className="h-8 w-8 text-muted-foreground hover:text-destructive"
				onClick={onRemove}
				aria-label="Remove this condition"
			>
				<Trash2 className="h-3.5 w-3.5" />
			</Button>
		</div>
	);
};
