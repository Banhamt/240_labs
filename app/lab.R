# Helpers the lab page loads into R (webR) once, before the student's first run.
# The page calls these; students never see them.
#
#   .lab_run(code, before)     run the student's code in the workspace, printing results the way the R console does
#   .lab_solve(id, before, solution, answers, hints)
#                              run a step's solution on the same data, in its own workspace
#   .lab_check(id, fn, labels, data)
#                              compare the student's last run with that solution
#   .lab_finding(code, fns, used)
#                              the three page-graded points of a Part C finding
#
# barplot(), hist() and boxplot() are wrapped so that each call records what was plotted and its title and labels.

.lab <- new.env()
.lab$plots <- list()      # the plot calls of the run in progress
.lab$student <- NULL      # the student's last run: values, plots, error
.lab$solutions <- list()  # solved steps, by id
.lab$data <- NULL         # the survey as first read, so a run always starts from the same data

.lab_record <- function(fn, plotted, args) {
  txt <- function(v) if (is.null(v)) NA_character_ else trimws(paste(as.character(v), collapse = " "))
  .lab$plots[[length(.lab$plots) + 1]] <- list(fn = fn, plotted = plotted,
    main = txt(args$main), xlab = txt(args$xlab), ylab = txt(args$ylab))
}
# The data argument of a plot call: the named one if there is one, else the first unnamed one.
.lab_first <- function(args, names) {
  for (n in names) if (!is.null(args[[n]])) return(args[[n]])
  nm <- names(args)
  i <- if (is.null(nm)) seq_along(args) else which(nm == "")
  if (length(i)) args[[i[1]]] else NULL
}

.lab_tools <- list(
  barplot = function(...) {
    args <- list(...)
    h <- .lab_first(args, c("height", "formula"))
    cl <- match.call(); cl[[1]] <- quote(graphics::barplot)
    r <- eval(cl, parent.frame())
    .lab_record("barplot", if (is.numeric(h)) unclass(h) else NULL, args)
    invisible(r)
  },
  hist = function(...) {
    args <- list(...)
    x <- .lab_first(args, "x")
    cl <- match.call(); cl[[1]] <- quote(graphics::hist)
    r <- eval(cl, parent.frame())
    .lab_record("hist", if (is.numeric(x)) sort(as.numeric(x)) else NULL, args)
    invisible(r)
  },
  boxplot = function(...) {
    args <- list(...)
    cl <- match.call(); cl[[1]] <- quote(graphics::boxplot)
    r <- eval(cl, parent.frame())
    # what a boxplot shows: the five numbers, group sizes and outliers of each box
    .lab_record("boxplot", list(stats = r$stats, n = r$n, out = sort(r$out), names = r$names), args)
    invisible(r)
  }
)
if ("lab:tools" %in% search()) detach("lab:tools")
attach(.lab_tools, name = "lab:tools", warn.conflicts = FALSE)

# Read the survey once; every run starts from this copy.
.lab_load <- function(read) {
  env <- new.env(parent = as.environment("lab:tools"))
  eval(parse(text = read), env)
  .lab$data <- env$data
  .lab$solutions <- list()
  assign("data", .lab$data, envir = globalenv())
  paste(names(.lab$data), collapse = "\t")
}

# Evaluate code one expression at a time, printing visible results (as the console does) and keeping them.
.lab_eval <- function(code, env, show) {
  values <- list()
  for (e in parse(text = code, keep.source = FALSE)) {
    r <- withVisible(eval(e, env))
    if (r$visible) {
      values <- c(values, list(r$value))   # (a NULL result is kept too)
      if (show) print(r$value)
    }
  }
  values
}

.lab_run <- function(code, before = "", zoom = 1) {
  .lab$plots <- list()
  .lab$student <- NULL
  assign("data", .lab$data, envir = globalenv())
  err <- ""; warn <- character(0); values <- list()
  tryCatch(
    withCallingHandlers({
      if (nzchar(before)) eval(parse(text = before), globalenv())
      if (zoom != 1) graphics::par(cex = zoom)   # larger text on the page's large graph
      values <- .lab_eval(code, globalenv(), TRUE)
    }, warning = function(w) {
      warn <<- c(warn, conditionMessage(w))
      invokeRestart("muffleWarning")
    }),
    error = function(e) {
      cl <- conditionCall(e)
      msg <- conditionMessage(e)
      # the R console's wording: "Error in mean(x) : ..." or, for a typing mistake, "Error: unexpected ..."
      top <- is.null(cl) || identical(cl, quote(eval(e, env))) || identical(cl[[1]], quote(parse))
      err <<- if (top)
                paste0("Error: ", sub("^<text>:", "line ", msg))
              else paste0("Error in ", paste(deparse(cl), collapse = " ")[1], " : ", msg)
    })
  .lab$student <- list(values = values, plots = .lab$plots, error = err)
  isNull <- any(vapply(values, is.null, TRUE))
  isNA <- any(vapply(values, function(v) is.atomic(v) && length(v) == 1 && is.na(v), TRUE))
  list(error = err, warnings = unique(warn), flags = c(if (isNull) "NULL", if (isNA) "NA"),
       plots = vapply(.lab$plots, function(p) p$fn, ""))
}

.lab_solve <- function(id, before, solution, answers = character(0), hints = character(0)) {
  if (!is.null(.lab$solutions[[id]])) return(.lab$solutions[[id]]$answers)
  .lab$plots <- list()
  env <- new.env(parent = as.environment("lab:tools"))
  assign("data", .lab$data, envir = env)
  if (nzchar(before)) eval(parse(text = before), env)
  values <- .lab_eval(solution, env, FALSE)
  num <- function(x) vapply(x[nzchar(x)], function(a) as.numeric(eval(parse(text = a), env))[1], 0, USE.NAMES = FALSE)
  out <- c(num(answers), num(hints))
  .lab$solutions[[id]] <- list(values = values, plots = .lab$plots, answers = out)
  .lab$plots <- list()
  out
}

# Same result? Numbers may be rounded to 1 decimal place or better; names and table-ness don't matter.
.lab_same <- function(a, b) {
  if (is.null(a) || is.null(b)) return(is.null(a) && is.null(b))
  if (is.list(a) || is.list(b)) {
    if (!(is.list(a) && is.list(b)) || length(a) != length(b)) return(FALSE)
    return(all(mapply(.lab_same, unname(a), unname(b))))
  }
  if (is.factor(a)) a <- as.character(a)
  if (is.factor(b)) b <- as.character(b)
  if (length(a) != length(b)) return(FALSE)
  if (is.numeric(a) && is.numeric(b)) {
    a <- as.vector(a); b <- as.vector(b)
    if (any(is.na(a) != is.na(b))) return(FALSE)
    ok <- !is.na(a)
    return(all(abs(a[ok] - b[ok]) <= 0.05 + 1e-9))
  }
  if (is.character(a) && is.character(b)) return(identical(as.vector(a), as.vector(b)))
  if (is.logical(a) && is.logical(b)) return(identical(as.vector(a), as.vector(b)))
  FALSE
}
.lab_last <- function(plots, fns) {
  hit <- Filter(function(p) p$fn %in% fns, plots)
  if (length(hit)) hit[[length(hit)]] else NULL
}
.lab_blank <- function(v) is.na(v) || !nzchar(v)

# Compare the student's last run with the step's solution. Returns the names of what is missing:
#   "value"   a result the solution prints isn't among the student's results
#   "plot"    no graph of the right kind          "data"   the graph shows different data
#   "main", "xlab", "ylab"                        that title or label is missing or blank
.lab_check <- function(id, fn = "", labels = character(0), data = TRUE) {
  sol <- .lab$solutions[[id]]; st <- .lab$student
  miss <- character(0)
  if (is.null(sol) || is.null(st) || nzchar(st$error)) return("error")
  for (v in sol$values)
    if (!any(vapply(st$values, function(s) .lab_same(s, v), TRUE))) { miss <- c(miss, "value"); break }
  if (nzchar(fn)) {
    want <- .lab_last(sol$plots, fn); got <- .lab_last(st$plots, fn)
    if (is.null(got)) miss <- c(miss, "plot")
    else {
      if (data && !is.null(want) && !.lab_same(got$plotted, want$plotted)) miss <- c(miss, "data")
      for (l in labels[nzchar(labels)]) if (.lab_blank(got[[l]])) miss <- c(miss, l)
    }
  }
  miss
}

# Part C: the page-graded points of a student's own graph (their last run).
#   graph   a graph of the right kind was made       labels  a title and an axis label, none left blank
#   new     it uses survey variables, and none that Parts A and B already graphed
.lab_finding <- function(code, fns, used) {
  st <- .lab$student
  ok <- !is.null(st) && !nzchar(st$error)
  got <- if (ok) .lab_last(st$plots, fns) else NULL
  vars <- tryCatch(intersect(all.names(parse(text = code, keep.source = FALSE)), names(.lab$data)),
                   error = function(e) character(0))
  labs <- if (is.null(got)) c(NA, NA) else c(got$xlab, got$ylab)
  given <- !is.na(labs)
  list(graph = !is.null(got),
       labels = !is.null(got) && !.lab_blank(got$main) && any(given) && all(nzchar(labs[given])),
       new = ok && length(vars) > 0 && !any(vars %in% used),
       vars = vars, reused = intersect(vars, used),
       fn = if (is.null(got)) "" else got$fn)
}
