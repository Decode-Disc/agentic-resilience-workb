---- MODULE Faulty ----
EXTENDS Integers, FiniteSets

CONSTANTS Controls, MaxBytes, MaxConcurrency

VARIABLES state, retainedBytes

vars == <<state, retainedBytes>>

CaptureOf(c) == IF c = 5 THEN 1 ELSE c
BytesOf(c) == IF c = 4 THEN 40 ELSE 25

Running == {c \in Controls : state[c] = "running"}

Init ==
    /\ state = [c \in Controls |-> "pending"]
    /\ retainedBytes = 0

(* Faulty: checks only retainedBytes and MaxConcurrency, omitting in-flight reservedBytes and same-capture exclusion. *)
Admit(c) ==
    /\ state[c] = "pending"
    /\ Cardinality(Running) < MaxConcurrency
    /\ retainedBytes + BytesOf(c) <= MaxBytes
    /\ state' = [state EXCEPT ![c] = "running"]
    /\ UNCHANGED retainedBytes

Retain(c) ==
    /\ state[c] = "running"
    /\ state' = [state EXCEPT ![c] = "completed"]
    /\ retainedBytes' = retainedBytes + BytesOf(c)

Next == \E c \in Controls : Admit(c) \/ Retain(c)

Spec == Init /\ [][Next]_vars

CapacityNeverExceeded == retainedBytes <= MaxBytes
ConcurrencyBounded == Cardinality(Running) <= MaxConcurrency
AtMostOneRunningPerCapture ==
    \A a, b \in Running : a # b => CaptureOf(a) # CaptureOf(b)

====
