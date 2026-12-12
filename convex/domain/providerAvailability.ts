const PAID_WORK_DISABLED_CODE = "paid_work_disabled" as const;

export function paidWorkDisabledErrorData() {
    return {
        code: PAID_WORK_DISABLED_CODE,
        message: "Paid provider work is disabled",
    };
}
