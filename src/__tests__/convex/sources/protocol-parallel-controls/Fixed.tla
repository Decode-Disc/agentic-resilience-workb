---- MODULE Fixed ----
EXTENDS Integers, FiniteSets

CONSTANTS Controls, MaxBytes, MaxConcurrency

VARIABLES state, retainedBytes, reservedBytes

vars == <<state, retainedBytes, reservedBytes>>

(* 5 controls across 4 captures: controls 1 and 5 share capture 1; 1..3 can all overlap concurrently. *)
CaptureOf(c) == IF c = 5 THEN 1 ELSE c
BytesOf(c) == IF c = 4 THEN 40 ELSE 25

SumReserved ==
    LET F[S \in SUBSET Controls] ==
        IF S = {} THEN 0
        ELSE LET x == CHOOSE y \in S : TRUE
             IN reservedBytes[x] + F[S \ {x}]
    IN F[Controls]

Running == {c \in Controls : state[c] = "running"}

Init ==
    /\ state = [c \in Controls |-> "pending"]
    /\ retainedBytes = 0
    /\ reservedBytes = [c \in Controls |-> 0]

Admit(c) ==
    /\ state[c] = "pending"
    /\ Cardinality(Running) < MaxConcurrency
    /\ \A r \in Running : CaptureOf(r) # CaptureOf(c)
    /\ retainedBytes + SumReserved + BytesOf(c) <= MaxBytes
    /\ state' = [state EXCEPT ![c] = "running"]
    /\ reservedBytes' = [reservedBytes EXCEPT ![c] = BytesOf(c)]
    /\ UNCHANGED retainedBytes

Retain(c) ==
    /\ state[c] = "running"
    /\ state' = [state EXCEPT ![c] = "completed"]
    /\ retainedBytes' = retainedBytes + BytesOf(c)
    /\ reservedBytes' = [reservedBytes EXCEPT ![c] = 0]

FailOrCancel(c) ==
    /\ state[c] = "running"
    /\ state' = [state EXCEPT ![c] = "failed"]
    /\ reservedBytes' = [reservedBytes EXCEPT ![c] = 0]
    /\ UNCHANGED retainedBytes

Done ==
    /\ \A c \in Controls : state[c] \in {"completed", "failed"} \/
        (state[c] = "pending" /\ retainedBytes + SumReserved + BytesOf(c) > MaxBytes)
    /\ UNCHANGED vars

Next ==
    \/ \E c \in Controls : Admit(c) \/ Retain(c) \/ FailOrCancel(c)
    \/ Done

Spec == Init /\ [][Next]_vars

CapacityNeverExceeded == retainedBytes + SumReserved <= MaxBytes
ConcurrencyBounded == Cardinality(Running) <= MaxConcurrency
AtMostOneRunningPerCapture ==
    \A a, b \in Running : a # b => CaptureOf(a) # CaptureOf(b)

====
