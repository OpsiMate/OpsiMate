import { ErrorAlert } from '@/components/ErrorAlert';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuditLogs } from '@/hooks/queries/audit/useAuditLogs';
import { formatDateTime, formatRelativeTime, parseUTCDate } from '@/lib/datetime';
import React, { useId, useState } from 'react';

interface ActionBadgeProps {
	variant: BadgeProps['variant'];
	className: string;
}

export const AuditLogTable: React.FC = () => {
	const pageSizeId = useId();
	const [page, setPage] = useState(1);
	const [pageSize, setPageSize] = useState(10);
	const { data, isLoading, error } = useAuditLogs(page, pageSize);
	const logs = data?.logs ?? [];
	const total = data?.total ?? 0;

	const totalPages = Math.ceil(total / pageSize);

	const getActionBadgeProps = (action: string): ActionBadgeProps => {
		switch (action) {
			case 'CREATE':
				return { variant: 'secondary', className: 'bg-green-100 text-green-800 border-green-200' };
			case 'UPDATE':
				return {
					variant: 'secondary',
					className: 'bg-yellow-100 text-yellow-800 border-yellow-200',
				};
			case 'DELETE':
				return { variant: 'destructive', className: '' };
			case 'RUN':
				return { variant: 'secondary', className: 'bg-blue-100 text-blue-800 border-blue-200' };
			default:
				return { variant: 'outline', className: '' };
		}
	};

	const handlePageChange = (newPage: number) => {
		setPage(newPage);
	};

	const handlePageSizeChange = (newSize: number) => {
		setPageSize(newSize);
		setPage(1);
	};

	const renderPageNumbers = () => {
		return Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
			let pageNum;
			if (totalPages <= 5) {
				pageNum = i + 1;
			} else if (page <= 3) {
				pageNum = i + 1;
			} else if (page >= totalPages - 2) {
				pageNum = totalPages - 4 + i;
			} else {
				pageNum = page - 2 + i;
			}

			return (
				<Button
					key={pageNum}
					variant={page === pageNum ? 'default' : 'outline'}
					size="sm"
					onClick={() => handlePageChange(pageNum)}
					className="min-w-[40px]"
				>
					{pageNum}
				</Button>
			);
		});
	};

	return (
		<div>
			<div className="flex justify-end items-center mb-4">
				<div className="flex items-center gap-2">
					<label htmlFor={pageSizeId} className="text-sm text-muted-foreground">
						Items per page:
					</label>
					<select
						id={pageSizeId}
						value={pageSize}
						onChange={(e) => handlePageSizeChange(Number(e.target.value))}
						className="border rounded px-3 py-1 text-sm"
					>
						{[5, 10, 15, 20].map((size) => (
							<option key={size} value={size}>
								{size}
							</option>
						))}
					</select>
				</div>
			</div>

			{isLoading ? (
				<div className="py-8 text-center">Loading audit logs...</div>
			) : error ? (
				<ErrorAlert message={error.message} className="mb-4" />
			) : (
				<>
					{logs.length === 0 ? (
						<div className="py-8 text-center text-muted-foreground">No audit logs found.</div>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Time</TableHead>
									<TableHead>Action</TableHead>
									<TableHead>Resource</TableHead>
									<TableHead>Resource Name</TableHead>
									<TableHead>User</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{logs.map((log) => {
									const actionProps = getActionBadgeProps(log.actionType);
									return (
										<TableRow key={log.id}>
											<TableCell>
												<span title={formatDateTime(parseUTCDate(log.timestamp))}>
													{formatRelativeTime(parseUTCDate(log.timestamp))}
												</span>
											</TableCell>
											<TableCell>
												<Badge variant={actionProps.variant} className={actionProps.className}>
													{log.actionType}
												</Badge>
											</TableCell>
											<TableCell>
												<Badge variant="secondary">{log.resourceType}</Badge>
											</TableCell>
											<TableCell>{log.resourceName || '-'}</TableCell>
											<TableCell>{log.userName || '-'}</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					)}

					{totalPages > 1 && (
						<div className="flex justify-center items-center gap-3 mt-6 pt-4 border-t">
							<Button
								variant="outline"
								size="sm"
								onClick={() => handlePageChange(Math.max(1, page - 1))}
								disabled={page === 1}
							>
								&larr; Previous
							</Button>

							<div className="flex items-center gap-2">{renderPageNumbers()}</div>

							<Button
								variant="outline"
								size="sm"
								onClick={() => handlePageChange(Math.min(totalPages, page + 1))}
								disabled={page === totalPages}
							>
								Next &rarr;
							</Button>
						</div>
					)}
				</>
			)}
		</div>
	);
};
