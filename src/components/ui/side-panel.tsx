"use client";

import { AnimatePresence, MotionConfig, motion } from "motion/react";
import type { ReactNode, Ref } from "react";
import useMeasure from "react-use-measure";

import { cn } from "@/lib/utils";

type PanelContainerProps = {
    panelOpen: boolean;
    handlePanelOpen: () => void;
    className?: string;
    videoUrl?: string;
    renderButton?: (handleToggle: () => void) => ReactNode;
    children: ReactNode;
    ref?: Ref<HTMLDivElement>;
};

const sectionVariants = {
    open: {
        width: "97%",
        transition: {
            duration: 0.3,
            ease: [0.42, 0, 0.58, 1] as const,
            delayChildren: 0.3,
            staggerChildren: 0.2,
        },
    },
    closed: {
        transition: { duration: 0.2, ease: [0.42, 0, 0.58, 1] as const },
    },
};

const sharedTransition = { duration: 0.6, ease: [0.42, 0, 0.58, 1] as const };

export function SidePanel({
    panelOpen,
    handlePanelOpen,
    className,
    renderButton,
    children,
    ref,
}: PanelContainerProps) {
    const [measureRef, bounds] = useMeasure();

    return (
        <ResizablePanel ref={ref}>
            <motion.div
                className={cn(
                    "bg-neutral-900 rounded-r-[calc(44px*var(--radius-scale))] w-[160px] md:w-[260px]",
                    className,
                )}
                animate={panelOpen ? "open" : "closed"}
                variants={sectionVariants}
                transition={{
                    duration: 0.2,
                    ease: [0.42, 0, 0.58, 1] as const,
                }}>
                <motion.div
                    animate={{
                        height: bounds.height > 0 ? bounds.height : 0.1,
                    }}
                    className="h-auto"
                    transition={{
                        type: "spring",
                        bounce: 0.02,
                        duration: 0.65,
                    }}>
                    <div ref={measureRef}>
                        <AnimatePresence mode="popLayout">
                            <motion.div
                                exit={{ opacity: 0 }}
                                transition={{
                                    ...sharedTransition,
                                    duration: sharedTransition.duration / 2,
                                }}
                                key="form">
                                <div
                                    className={cn(
                                        "flex items-center w-full justify-start pl-4 md:pl-4 py-1 md:py-3",
                                        panelOpen ? "pr-3" : "",
                                    )}>
                                    {renderButton?.(handlePanelOpen)}
                                </div>

                                {panelOpen && (
                                    <motion.div
                                        exit={{ opacity: 0 }}
                                        transition={sharedTransition}>
                                        {children}
                                    </motion.div>
                                )}
                            </motion.div>
                        </AnimatePresence>
                    </div>
                </motion.div>
            </motion.div>
        </ResizablePanel>
    );
}

export default SidePanel;

type ResizablePanelProps = {
    children: ReactNode;
    ref?: Ref<HTMLDivElement>;
};

function ResizablePanel({ children, ref }: ResizablePanelProps) {
    const transition = {
        type: "tween" as const,
        ease: [0.42, 0, 0.58, 1] as const,
        duration: 0.4,
    };

    return (
        <MotionConfig transition={transition}>
            <div className="flex w-full flex-col items-start">
                <div className="mx-auto w-full">
                    <div
                        ref={ref}
                        className={cn(
                            children ? "rounded-r-none" : "rounded-sm",
                            "relative overflow-hidden",
                        )}>
                        {children}
                    </div>
                </div>
            </div>
        </MotionConfig>
    );
}
